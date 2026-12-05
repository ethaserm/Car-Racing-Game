"""Builds the garage cars and exports client/public/models/cars/<id>.glb.

Run headless:  python3 tools/blender/cars.py [ids...] [--render OUT_DIR]

Same pipeline, conventions and helpers as car.py (the default jeep, client/public/models/car.glb):
  * Blender front = -Y, up = +Z, left = +X; ground contact plane z = 0.
  * Root node 'car' (body mesh, origin at ground centre) with child nodes wheel_FL / wheel_FR /
    wheel_RL / wheel_RR whose origins sit on the hubs (the game turns them into steer + spin pivots).
  * The material named 'Body' is the paint the game tints per player; everything else keeps its colour.
  * Flat shaded, no textures, no UVs, and no vertex normals (the game renders every car with
    flatShading, which derives face normals in the shader): ~55-65 KB per car.

Cars:
  hatch   Rally Hatch   short tall hot hatch: light pod, roof spoiler, wide arches, mud flaps
  muscle  Muscle Coupe  long low shark-nosed coupe: blower, fastback, fat rear tyres, ducktail
  pickup  Trail Pickup  lifted crew pickup: tall cab, open bed with sport bar, steel bumper + winch
  buggy   Dune Buggy    open tube-frame buggy: wedge nose, exposed seats and engine, big rear wheels
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bpy  # noqa: E402
import bmesh  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

import car as C  # noqa: E402  (shared helpers: box, frustum, poly_prism, cyl, beam, arch, join, ...)
from car import arch, beam, box, cyl, frustum, make_mat, poly_prism, bm_obj, join, link, tri_count  # noqa: E402

ROOT = C.ROOT
OUT_DIR = os.path.join(ROOT, 'client', 'public', 'models', 'cars')


def base_mats(body='#F2543D', rim='#FFF6E3', cream='#FFF6E3'):
    return {
        'Body': make_mat('Body', body, rough=0.45),
        'Cream': make_mat('Cream', cream, rough=0.55),
        'Trim': make_mat('Trim', '#2B2B2B', rough=0.7),
        'Glass': make_mat('Glass', '#2E3F55', rough=0.12, metal=0.1),
        'Tyre': make_mat('Tyre', '#262626', rough=0.9),
        'Rim': make_mat('Rim', rim, rough=0.4),
        'Metal': make_mat('Metal', '#B9BEC4', rough=0.3, metal=0.6),
        'Headlight': make_mat('Headlight', '#FFF4CF', rough=0.2, emit='#FFF0C2', emit_strength=2.0),
        'TailLight': make_mat('TailLight', '#E0201B', rough=0.3, emit='#FF2A1A', emit_strength=2.0),
        'Amber': make_mat('Amber', '#FFB238', rough=0.3, emit='#FFA020', emit_strength=1.0),
    }


def both(fn):
    """fn(sx) -> list of parts; returns parts for sx = +1 and -1."""
    out = []
    for sx in (1, -1):
        r = fn(sx)
        out += r if isinstance(r, list) else [r]
    return out


def wedge(name, pts, x0, x1, mat, bev=0.0, seg=2):
    return poly_prism(name, pts, x0, x1, mat, bev=bev, seg=seg)


# ---------------------------------------------------------------- wheels
def build_wheel(M, name, r, w, style='road', rim_r=None, sides=16, rim_mat=None, tread_n=12, face_style=None):
    """Wheel at origin, axle along X, symmetric (serves both sides). r = outer radius incl. tread."""
    parts = []
    rim_mat = rim_mat or M['Rim']
    if style == 'mud':
        core = r - 0.06
        parts.append(cyl('tyre', core, w, sides, (0, 0, 0), 'X', M['Tyre']))
        for row, x in enumerate((-w * 0.25, w * 0.25)):
            for i in range(tread_n):
                a = 2 * math.pi * (i + 0.5 * row) / tread_n
                bm = bmesh.new()
                bmesh.ops.create_cube(bm, size=1.0)
                for v in bm.verts:
                    t = 0.78 if v.co.z > 0 else 1.0
                    v.co = Vector((v.co.x * w * 0.47, v.co.y * (2 * math.pi * core / tread_n) * 0.62 * t, v.co.z * 0.09))
                bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z < -0.9], context='FACES_ONLY')
                bmesh.ops.transform(bm, matrix=Matrix.Rotation(a, 4, 'X') @ Matrix.Translation((x, 0, core + 0.02)), verts=bm.verts)
                parts.append(bm_obj('tread', bm, M['Tyre']))
        rim_r = rim_r or core * 0.66
    elif style == 'rally':
        # gravel tyre: chamfered carcass with a single row of short blocks
        core = r - 0.03
        parts.append(cyl('tyre', core, w, sides, (0, 0, 0), 'X', M['Tyre'], bev=0.03, seg=1))
        for i in range(tread_n):
            a = 2 * math.pi * i / tread_n
            for x in (-w * 0.22, w * 0.22):
                bm = bmesh.new()
                bmesh.ops.create_cube(bm, size=1.0)
                off = (i % 2) * 0.5 - 0.25
                for v in bm.verts:
                    v.co = Vector((v.co.x * w * 0.36, v.co.y * (2 * math.pi * core / tread_n) * 0.5, v.co.z * 0.045))
                bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z < -0.9], context='FACES_ONLY')
                bmesh.ops.transform(bm, matrix=Matrix.Rotation(a + off * 0.12, 4, 'X') @ Matrix.Translation((x, 0, core + 0.012)), verts=bm.verts)
                parts.append(bm_obj('tread', bm, M['Tyre']))
        rim_r = rim_r or core * 0.66
    else:  # 'road' / 'fat': smooth carcass with a sidewall bulge
        parts.append(cyl('tyre', r, w, sides, (0, 0, 0), 'X', M['Tyre'], bev=0.045, seg=2))
        rim_r = rim_r or r * 0.64

    face_style = face_style or style
    rim_w = w + 0.01
    parts.append(cyl('rim', rim_r, rim_w, 12, (0, 0, 0), 'X', rim_mat))
    face = rim_w / 2
    for sx in (-1, 1):
        if face_style in ('road', 'fat'):
            parts.append(cyl('rim_dish', rim_r * 0.82, 0.02, 12, (sx * (face + 0.004), 0, 0), 'X', M['Trim']))
            parts.append(cyl('hub', rim_r * 0.32, 0.07, 8, (sx * (face + 0.02), 0, 0), 'X', M['Metal'], r2=rim_r * 0.22))
        elif face_style == 'rally':
            # white "turbo fan" style: dark ring and 6 round holes as dark discs
            parts.append(cyl('rim_lip', rim_r * 0.9, 0.02, 12, (sx * (face + 0.004), 0, 0), 'X', rim_mat))
            for k in range(6):
                a = 2 * math.pi * (k + 0.5) / 6
                parts.append(cyl('hole', rim_r * 0.17, 0.02, 6, (sx * (face + 0.012), math.cos(a) * rim_r * 0.58, math.sin(a) * rim_r * 0.58), 'X', M['Trim']))
            parts.append(cyl('hub', rim_r * 0.3, 0.06, 8, (sx * (face + 0.02), 0, 0), 'X', M['Trim'], r2=rim_r * 0.2))
        else:  # mud: beadlock ring with bolts
            parts.append(cyl('rim_lip', rim_r * 0.78, 0.02, 12, (sx * (face + 0.004), 0, 0), 'X', M['Trim']))
            parts.append(cyl('bead', rim_r * 1.02, 0.03, 12, (sx * (face + 0.006), 0, 0), 'X', rim_mat, r2=rim_r * 0.92))
            for k in range(8):
                a = 2 * math.pi * k / 8
                parts.append(box('bolt', (sx * (face + 0.022), math.cos(a) * rim_r * 0.92, math.sin(a) * rim_r * 0.92), (0.03, 0.035, 0.035), M['Metal']))
            parts.append(cyl('hub', rim_r * 0.34, 0.08, 8, (sx * (face + 0.03), 0, 0), 'X', M['Metal'], r2=rim_r * 0.24))
    return join(parts, name)


def _rot_x(ob, a, at):
    """Rotate an object's mesh about X by `a`, then move it to `at` (baked into the mesh)."""
    ob.data.transform(Matrix.Translation(at) @ Matrix.Rotation(a, 4, 'X'))
    return ob


def spoke_ring(M, name, r, face, n, mat, width=0.07, depth=0.03):
    parts = []
    for sx in (-1, 1):
        for k in range(n):
            a = 2 * math.pi * k / n
            parts.append(_rot_x(box(name, (0, 0, 0), (depth, width, r), mat), a, (sx * face, -math.sin(a) * r / 2, math.cos(a) * r / 2)))
    return parts


def wheel_road(M, name, r, w, rim_mat, slots=5):
    """Muscle 'slot mag' wheel."""
    parts = [cyl('tyre', r, w, 16, (0, 0, 0), 'X', M['Tyre'], bev=0.05, seg=2)]
    rim_r = r * 0.62
    face = (w + 0.01) / 2
    parts.append(cyl('rim', rim_r, w + 0.01, 12, (0, 0, 0), 'X', rim_mat))
    for sx in (-1, 1):
        parts.append(cyl('rim_dish', rim_r * 0.82, 0.02, 12, (sx * (face + 0.004), 0, 0), 'X', M['Trim']))
        parts.append(cyl('hub', rim_r * 0.30, 0.07, 8, (sx * (face + 0.025), 0, 0), 'X', M['Metal'], r2=rim_r * 0.2))
    parts += spoke_ring(M, 'spoke', rim_r * 0.82, face + 0.012, slots, rim_mat, width=0.08)
    return join(parts, name)


def attach_wheels(body, specs):
    """specs: list of (node_name, mesh_object, x, y, hub_z). Mesh objects are shared and then removed."""
    wheels = []
    used = []
    for name, src, x, y, z in specs:
        w = link(name, src.data)
        w.location = (x, y, z)
        w.parent = body
        wheels.append(w)
        if src not in used:
            used.append(src)
    for src in used:
        nm = src.data.name
        bpy.data.objects.remove(src, do_unlink=True)
        src_data = [w.data for w in wheels if w.data.name == nm]
        for d in src_data:
            d.name = nm
    return wheels


# ---------------------------------------------------------------- shared details
def mirror_pair(name, center, size, mat, bev=0.02):
    x, y, z = center
    return [box(name, (x, y, z), size, mat, bev=bev, seg=1), box(name, (-x, y, z), size, mat, bev=bev, seg=1)]


def side_mirrors(M, x, y, z, arm_from_x, body_mat=None):
    parts = []
    for sx in (-1, 1):
        parts.append(beam('mirror_arm', (sx * arm_from_x, y + 0.04, z - 0.06), (sx * x, y, z), 0.02, M['Trim']))
        parts.append(box('mirror', (sx * (x + 0.02), y, z + 0.03), (0.08, 0.10, 0.13), body_mat or M['Body'], bev=0.02, seg=1))
        parts.append(box('mirror_glass', (sx * (x + 0.02), y + 0.055, z + 0.03), (0.06, 0.02, 0.09), M['Glass']))
    return parts


# ================================================================ HATCH
def build_hatch():
    M = base_mats(body='#2F7DE1', rim='#FFF6E3')
    B, Cr, T = M['Body'], M['Cream'], M['Trim']
    R, WX, YF, YR = 0.38, 0.79, -1.16, 1.16
    p = []
    # lower body (side profile across the width): short nose, near-vertical tail
    prof = [(-1.80, 0.34), (1.72, 0.34), (1.80, 0.50), (1.78, 1.00), (-0.62, 1.02), (-1.62, 0.86), (-1.86, 0.70), (-1.86, 0.46)]
    p.append(poly_prism('tub', prof, -0.76, 0.76, B, bev=0.07, seg=2))
    # bonnet bulge + vent
    p.append(frustum('bonnet', (0.60, -1.60, -0.66, 0.92), (0.50, -1.50, -0.70, 1.02), B, bev=0.04, seg=1))
    for x in (-0.12, 0.12):
        p.append(box('bonnet_vent', (x, -1.10, 1.0), (0.16, 0.30, 0.035), T, bev=0.008, seg=1))
    # box-flared arches (blistered, in body colour, rally style)
    for wy in (YF, YR):
        p.append(frustum('blister', (0.90, wy - 0.56, wy + 0.56, 0.36), (0.88, wy - 0.42, wy + 0.42, 0.84), B, bev=0.05, seg=1))
        p.append(arch('arch_lip', wy, R, 0.80, 0.93, 0.43, 0.50, T, seg=7, a0=-2, a1=182))
        p.append(arch('arch_lip', wy, R, -0.93, -0.80, 0.43, 0.50, T, seg=7, a0=-2, a1=182))
    # cabin: tall glasshouse, short overhangs
    p.append(frustum('cabin_glass', (0.72, -0.64, 1.62, 1.00), (0.61, -0.06, 1.30, 1.50), M['Glass']))
    for sx in (-1, 1):
        p.append(beam('a_pillar', (sx * 0.73, -0.65, 1.02), (sx * 0.62, -0.07, 1.50), 0.05, B))
        p.append(beam('b_pillar', (sx * 0.71, 0.56, 1.02), (sx * 0.63, 0.56, 1.50), 0.055, B))
        p.append(beam('c_pillar', (sx * 0.70, 1.62, 1.02), (sx * 0.61, 1.30, 1.50), 0.10, B))
        p.append(beam('belt', (sx * 0.735, -0.62, 1.03), (sx * 0.735, 1.62, 1.03), 0.035, B))
    p.append(beam('cowl', (-0.72, -0.66, 1.03), (0.72, -0.66, 1.03), 0.045, T))
    # contrasting cream roof, roof vent, roof spoiler
    p.append(box('roof', (0, 0.62, 1.53), (1.30, 1.46, 0.09), Cr, bev=0.035))
    p.append(frustum('roof_vent', (0.16, 0.02, 0.36, 1.57), (0.12, 0.10, 0.36, 1.65), T, bev=0.015, seg=1))
    p.append(frustum('spoiler', (0.64, 1.24, 1.62, 1.52), (0.68, 1.34, 1.74, 1.60), B, bev=0.02, seg=1))
    for sx in (-1, 1):
        p.append(box('spoiler_end', (sx * 0.68, 1.52, 1.53), (0.04, 0.40, 0.17), T, bev=0.01, seg=1))
    p.append(beam('antenna', (0.42, 1.05, 1.56), (0.42, 1.35, 1.95), 0.008, T, sides=4))
    # front: grille, rect headlights, the rally light pod
    p.append(box('grille', (0, -1.865, 0.66), (0.86, 0.05, 0.20), T, bev=0.01, seg=1))
    for sx in (-1, 1):
        p.append(box('headlight', (sx * 0.56, -1.86, 0.70), (0.30, 0.05, 0.15), M['Headlight'], bev=0.015, seg=1))
        p.append(box('hl_bezel', (sx * 0.56, -1.845, 0.70), (0.36, 0.04, 0.21), T))
        p.append(box('indicator', (sx * 0.62, -1.85, 0.53), (0.12, 0.04, 0.05), M['Amber']))
    p.append(box('bumper_f', (0, -1.90, 0.42), (1.62, 0.16, 0.18), T, bev=0.05, seg=2))
    p.append(box('pod_bar', (0, -2.02, 0.84), (1.08, 0.08, 0.06), T, bev=0.015, seg=1))
    for sx in (-1, 1):
        p.append(beam('pod_leg', (sx * 0.30, -1.94, 0.52), (sx * 0.30, -2.02, 0.82), 0.025, T, sides=4))
    for x in (-0.39, -0.13, 0.13, 0.39):
        p.append(cyl('pod_can', 0.115, 0.10, 12, (x, -2.06, 0.94), 'Y', T, bev=0.01))
        p.append(cyl('pod_lamp', 0.088, 0.10, 12, (x, -2.075, 0.94), 'Y', M['Headlight']))
    p.append(box('plate_f', (0, -1.99, 0.42), (0.40, 0.02, 0.11), Cr, bev=0.006, seg=1))
    p.append(box('tow_hook', (0.50, -2.00, 0.34), (0.06, 0.10, 0.06), M['Amber']))
    # rear
    p.append(box('bumper_r', (0, 1.80, 0.44), (1.58, 0.14, 0.18), T, bev=0.05, seg=2))
    for sx in (-1, 1):
        p.append(box('taillight', (sx * 0.62, 1.79, 0.84), (0.22, 0.05, 0.16), M['TailLight'], bev=0.015, seg=1))
    p.append(box('hatch_line', (0, 1.795, 0.98), (1.30, 0.02, 0.025), T))
    p.append(box('plate_r', (0, 1.875, 0.46), (0.40, 0.02, 0.11), Cr, bev=0.006, seg=1))
    p.append(cyl('exhaust', 0.075, 0.28, 10, (-0.45, 1.82, 0.32), 'Y', M['Metal']))
    p.append(cyl('exhaust_tip', 0.05, 0.29, 8, (-0.45, 1.82, 0.32), 'Y', T))
    # sides: skirts, livery, mirrors, door lines, mud flaps
    for sx in (-1, 1):
        p.append(box('skirt', (sx * 0.80, 0.0, 0.40), (0.10, 1.30, 0.10), T, bev=0.02, seg=1))
        p.append(box('door_line', (sx * 0.765, 0.50, 0.70), (0.01, 0.015, 0.56), T))
        p.append(box('door_handle', (sx * 0.77, 0.32, 0.92), (0.02, 0.12, 0.03), T))
        p.append(box('stripe_lo', (sx * 0.765, 0.0, 0.52), (0.012, 1.30, 0.06), Cr))
        p.append(box('stripe_hi', (sx * 0.765, 0.0, 0.62), (0.012, 1.30, 0.03), Cr))
        p.append(cyl('roundel', 0.19, 0.02, 12, (sx * 0.765, -0.05, 0.80), 'X', Cr))
        p.append(cyl('roundel_dot', 0.09, 0.03, 8, (sx * 0.768, -0.05, 0.80), 'X', T))
        for wy in (YF, YR):
            p.append(box('mudflap', (sx * 0.80, wy + 0.47, 0.26), (0.22, 0.025, 0.24), Cr))
    p += side_mirrors(M, 0.90, -0.56, 1.10, 0.72)
    body = join(p, 'car')
    wf = build_wheel(M, 'wheel', R, 0.28, style='rally', tread_n=14)
    wheels = attach_wheels(body, [('wheel_FL', wf, WX, YF, R), ('wheel_FR', wf, -WX, YF, R),
                                  ('wheel_RL', wf, WX, YR, R), ('wheel_RR', wf, -WX, YR, R)])
    return body, wheels


# ================================================================ MUSCLE
def build_muscle():
    M = base_mats(body='#F2B233', rim='#C9CED4')
    M['Rim'].node_tree.nodes['Principled BSDF'].inputs['Metallic'].default_value = 0.7
    B, Cr, T, Me = M['Body'], M['Cream'], M['Trim'], M['Metal']
    RF, RR = 0.40, 0.45
    WXF, WXR, YF, YR = 0.80, 0.82, -1.42, 1.34
    p = []
    # long low body with a forward-leaning shark nose
    prof = [(-2.16, 0.32), (2.08, 0.32), (2.18, 0.48), (2.16, 0.88), (-0.30, 0.93), (-2.18, 0.88), (-2.30, 0.76), (-2.26, 0.50)]
    p.append(poly_prism('tub', prof, -0.84, 0.84, B, bev=0.06, seg=2))
    # rear haunches over the fat tyres, subtle front arches
    p.append(frustum('haunch', (0.98, 0.70, 2.00, 0.36), (0.94, 0.86, 1.86, 0.86), B, bev=0.06, seg=2))
    p.append(arch('arch_r', YR, RR, 0.86, 0.99, 0.50, 0.55, T, seg=7, a0=-2, a1=182, bev=0.01))
    p.append(arch('arch_r', YR, RR, -0.99, -0.86, 0.50, 0.55, T, seg=7, a0=-2, a1=182, bev=0.01))
    for sx in (-1, 1):
        p.append(arch('arch_f', YF, RF, sx * 0.84 - 0.06, sx * 0.84 + 0.06, 0.45, 0.50, T, seg=7, a0=-2, a1=182, bev=0.01))
    # hood power bulge + supercharger blower poking through + scoop
    p.append(frustum('hood_bulge', (0.40, -2.00, -0.40, 0.92), (0.32, -1.90, -0.46, 0.98), B, bev=0.03, seg=1))
    p.append(box('blower', (0, -1.05, 1.06), (0.40, 0.56, 0.20), Me, bev=0.03, seg=1))
    for x in (-0.12, 0.12):
        for y in (-1.22, -0.92):
            p.append(cyl('blower_rib', 0.05, 0.03, 6, (x, y, 1.17), 'Z', Me))
    p.append(frustum('scoop', (0.24, -1.30, -0.80, 1.15), (0.20, -1.18, -0.82, 1.35), T, bev=0.02, seg=1))
    p.append(box('scoop_mouth', (0, -1.205, 1.24), (0.32, 0.02, 0.14), M['Tyre']))
    for x in (-0.22, 0.22):
        p.append(cyl('hood_pin', 0.03, 0.03, 6, (x, -1.95, 0.935), 'Z', Me))
    # cabin: low greenhouse with a long fastback
    p.append(poly_prism('glass', [(-0.32, 0.90), (1.80, 0.90), (0.98, 1.36), (0.22, 1.37)], -0.70, 0.70, M['Glass']))
    p.append(poly_prism('roof', [(0.18, 1.34), (1.02, 1.34), (0.98, 1.43), (0.24, 1.43)], -0.68, 0.68, B, bev=0.03, seg=1))
    for sx in (-1, 1):
        # fastback sail panels (body colour) leave a slim quarter window
        p.append(poly_prism('sail', [(0.80, 0.92), (1.90, 0.92), (1.00, 1.38), (0.82, 1.38)], sx * 0.66, sx * 0.725, B, bev=0.012, seg=1))
        p.append(beam('a_pillar', (sx * 0.71, -0.32, 0.92), (sx * 0.665, 0.22, 1.38), 0.045, B))
        p.append(beam('belt', (sx * 0.72, -0.32, 0.93), (sx * 0.72, 1.85, 0.93), 0.03, Me))
    p.append(beam('cowl', (-0.70, -0.33, 0.93), (0.70, -0.33, 0.93), 0.04, T))
    # ducktail spoiler on the deck
    p.append(poly_prism('ducktail', [(1.80, 0.88), (2.16, 0.88), (2.22, 1.04), (2.10, 1.04)], -0.80, 0.80, B, bev=0.02, seg=1))
    # twin cream racing stripes: hood, roof, deck
    for x in (-0.20, 0.20):
        p.append(box('stripe_hood', (x, -1.20, 0.986), (0.17, 1.56, 0.012), Cr))
        p.append(box('stripe_roof', (x, 0.60, 1.437), (0.17, 0.78, 0.012), Cr))
        p.append(poly_prism('stripe_fast', [(1.00, 1.37), (1.04, 1.37), (1.82, 0.93), (1.78, 0.93)], x - 0.085, x + 0.085, Cr))
        p.append(box('stripe_duck', (x, 2.0, 0.95), (0.17, 0.30, 0.012), Cr))
    # front: black grille with quad round lamps, chrome bumper
    p.append(box('grille', (0, -2.27, 0.64), (1.40, 0.05, 0.22), T, bev=0.01, seg=1))
    for sx in (-1, 1):
        for x in (0.48, 0.70):
            p.append(cyl('hl_bezel', 0.105, 0.05, 12, (sx * x, -2.285, 0.64), 'Y', Me))
            p.append(cyl('headlight', 0.08, 0.05, 12, (sx * x, -2.30, 0.64), 'Y', M['Headlight']))
    for x in (-0.16, 0.0, 0.16):
        p.append(box('grille_bar', (x, -2.295, 0.64), (0.03, 0.02, 0.18), Me))
    p.append(box('bumper_f', (0, -2.30, 0.42), (1.70, 0.10, 0.10), Me, bev=0.035, seg=2))
    p.append(box('splitter', (0, -2.20, 0.31), (1.50, 0.16, 0.04), T))
    # rear: full-width tail bar, chrome bumper, twin pipes
    p.append(box('tail_panel', (0, 2.18, 0.74), (1.50, 0.04, 0.18), T, bev=0.01, seg=1))
    for sx in (-1, 1):
        p.append(box('taillight', (sx * 0.42, 2.20, 0.74), (0.54, 0.04, 0.12), M['TailLight']))
    p.append(box('bumper_r', (0, 2.20, 0.46), (1.66, 0.10, 0.10), Me, bev=0.035, seg=2))
    p.append(box('plate_r', (0, 2.215, 0.60), (0.40, 0.02, 0.11), Cr, bev=0.006, seg=1))
    for sx in (-1, 1):
        p.append(cyl('pipe_r', 0.06, 0.22, 10, (sx * 0.55, 2.20, 0.30), 'Y', Me))
        p.append(cyl('pipe_r_in', 0.04, 0.23, 8, (sx * 0.55, 2.20, 0.30), 'Y', T))
        # side exhausts under the doors
        p.append(cyl('side_pipe', 0.065, 1.30, 10, (sx * 0.90, 0.0, 0.30), 'Y', Me))
        for y in (-0.45, -0.15, 0.15, 0.45):
            p.append(box('pipe_heat', (sx * 0.95, y, 0.30), (0.02, 0.12, 0.10), T))
        p.append(box('door_line', (sx * 0.845, 0.40, 0.62), (0.01, 0.015, 0.54), T))
        p.append(box('door_handle', (sx * 0.85, 0.20, 0.84), (0.02, 0.12, 0.025), Me))
        p.append(box('side_scoop', (sx * 0.86, 0.98, 0.66), (0.04, 0.30, 0.12), T, bev=0.01, seg=1))
        if sx > 0:
            p.append(box('fuel_cap', (sx * 0.86, 1.70, 0.84), (0.02, 0.10, 0.10), Me))
    p += side_mirrors(M, 0.86, -0.22, 1.00, 0.70)
    body = join(p, 'car')
    wf = wheel_road(M, 'wheel_f', RF, 0.28, M['Rim'])
    wr = wheel_road(M, 'wheel_r', RR, 0.40, M['Rim'])
    wheels = attach_wheels(body, [('wheel_FL', wf, WXF, YF, RF), ('wheel_FR', wf, -WXF, YF, RF),
                                  ('wheel_RL', wr, WXR, YR, RR), ('wheel_RR', wr, -WXR, YR, RR)])
    return body, wheels


# ================================================================ PICKUP
def build_pickup():
    M = base_mats(body='#3FA34D', rim='#4A4D55')
    M['Wood'] = make_mat('Wood', '#B07A45', rough=0.8)
    B, Cr, T, Me = M['Body'], M['Cream'], M['Trim'], M['Metal']
    R, WX, YF, YR = 0.48, 0.90, -1.46, 1.40
    p = []
    # front clip: tall square nose
    prof = [(-2.26, 0.62), (0.76, 0.62), (0.76, 1.30), (-2.16, 1.30), (-2.30, 1.18), (-2.32, 0.78)]
    p.append(poly_prism('front', prof, -0.86, 0.86, B, bev=0.06, seg=2))
    p.append(frustum('hood_bulge', (0.56, -2.14, -0.62, 1.28), (0.48, -2.06, -0.66, 1.36), B, bev=0.03, seg=1))
    # cab
    p.append(frustum('cab_glass', (0.84, -0.60, 0.76, 1.28), (0.75, -0.20, 0.72, 2.00), M['Glass']))
    for sx in (-1, 1):
        p.append(beam('a_pillar', (sx * 0.85, -0.61, 1.30), (sx * 0.76, -0.21, 2.0), 0.06, B))
        p.append(beam('b_pillar', (sx * 0.84, 0.10, 1.30), (sx * 0.765, 0.10, 2.0), 0.06, B))
        p.append(beam('c_pillar', (sx * 0.84, 0.76, 1.30), (sx * 0.755, 0.72, 2.0), 0.10, B))
        p.append(beam('belt', (sx * 0.86, -0.60, 1.31), (sx * 0.86, 0.78, 1.31), 0.04, B))
    p.append(beam('cowl', (-0.85, -0.62, 1.31), (0.85, -0.62, 1.31), 0.05, T))
    p.append(box('roof', (0, 0.26, 2.02), (1.60, 1.04, 0.10), B, bev=0.04))
    for x in (-0.30, 0.0, 0.30):
        p.append(box('marker', (x, -0.23, 2.06), (0.12, 0.05, 0.05), M['Amber']))
    # bed: dark liner floor, body walls, tailgate
    p.append(box('bed_floor', (0, 1.52, 0.86), (1.62, 1.44, 0.08), T))
    p.append(box('bed_under', (0, 1.52, 0.72), (1.66, 1.44, 0.22), B, bev=0.04, seg=1))
    for sx in (-1, 1):
        p.append(box('bed_wall', (sx * 0.84, 1.52, 1.06), (0.10, 1.46, 0.50), B, bev=0.03, seg=1))
        p.append(box('bed_rail', (sx * 0.84, 1.52, 1.325), (0.13, 1.48, 0.04), T))
    p.append(box('bed_front', (0, 0.83, 1.06), (1.62, 0.10, 0.50), B, bev=0.02, seg=1))
    p.append(box('tailgate', (0, 2.22, 1.02), (1.66, 0.09, 0.56), B, bev=0.03, seg=1))
    p.append(box('tg_handle', (0, 2.27, 1.18), (0.30, 0.02, 0.06), T))
    # sport bar with light bar
    for sx in (-1, 1):
        p.append(beam('bar_up', (sx * 0.76, 0.95, 1.32), (sx * 0.70, 0.95, 2.02), 0.045, T))
        p.append(beam('bar_brace', (sx * 0.70, 0.95, 2.0), (sx * 0.76, 1.60, 1.32), 0.035, T))
    p.append(beam('bar_top', (-0.70, 0.95, 2.02), (0.70, 0.95, 2.02), 0.045, T))
    p.append(box('lightbar', (0, 0.95, 2.13), (1.10, 0.12, 0.13), T, bev=0.025, seg=1))
    for x in (-0.36, -0.12, 0.12, 0.36):
        p.append(cyl('bar_lamp', 0.05, 0.03, 8, (x, 0.885, 2.13), 'Y', M['Headlight']))
    # cargo: crate and jerry cans
    p.append(box('crate', (0.35, 1.70, 1.10), (0.58, 0.56, 0.42), M['Wood'], bev=0.02, seg=1))
    for y in (1.52, 1.88):
        p.append(box('crate_slat', (0.35, y, 1.10), (0.60, 0.04, 0.44), T))
    for y in (1.30, 1.56):
        p.append(box('jerry', (-0.52, y, 1.12), (0.16, 0.22, 0.44), M['TailLight'], bev=0.02, seg=1))
        p.append(box('jerry_cap', (-0.52, y - 0.05, 1.36), (0.05, 0.05, 0.05), T))
    # front: big grille, square lamps, steel bumper + winch
    p.append(box('grille', (0, -2.33, 0.98), (1.06, 0.05, 0.40), T, bev=0.01, seg=1))
    for z in (0.88, 0.98, 1.08):
        p.append(box('grille_bar', (0, -2.355, z), (0.98, 0.02, 0.04), Me))
    for sx in (-1, 1):
        p.append(box('hl_bezel', (sx * 0.68, -2.33, 1.02), (0.26, 0.04, 0.24), T))
        p.append(box('headlight', (sx * 0.68, -2.345, 1.02), (0.20, 0.04, 0.18), M['Headlight']))
        p.append(box('indicator', (sx * 0.68, -2.34, 0.82), (0.20, 0.04, 0.06), M['Amber']))
    p.append(box('bumper_f', (0, -2.42, 0.64), (2.00, 0.22, 0.22), Me, bev=0.04, seg=1))
    p.append(cyl('winch', 0.09, 0.56, 10, (0, -2.52, 0.66), 'X', T))
    p.append(box('fairlead', (0, -2.585, 0.66), (0.20, 0.03, 0.08), Me))
    p.append(beam('hook', (0, -2.60, 0.64), (0, -2.64, 0.55), 0.025, M['Amber'], sides=4))
    for sx in (-1, 1):
        p.append(beam('stinger', (sx * 0.30, -2.52, 0.74), (sx * 0.12, -2.56, 1.08), 0.03, T))
    p.append(beam('stinger_top', (-0.13, -2.56, 1.08), (0.13, -2.56, 1.08), 0.03, T))
    # rear bumper + tail lights
    p.append(box('bumper_r', (0, 2.30, 0.66), (1.86, 0.18, 0.18), Me, bev=0.03, seg=1))
    for sx in (-1, 1):
        p.append(box('taillight', (sx * 0.85, 2.24, 1.05), (0.06, 0.06, 0.34), M['TailLight']))
    p.append(box('plate_r', (0, 2.27, 0.92), (0.40, 0.02, 0.11), Cr, bev=0.006, seg=1))
    # sides: flares, rock sliders, steps, mirrors, door lines, chassis underneath
    for wy in (YF, YR):
        p.append(arch('flare', wy, R, 0.80, 1.06, 0.54, 0.64, T, seg=7, a0=-6, a1=186))
        p.append(arch('flare', wy, R, -1.06, -0.80, 0.54, 0.64, T, seg=7, a0=-6, a1=186))
    for sx in (-1, 1):
        p.append(box('step', (sx * 0.92, -0.25, 0.54), (0.16, 1.30, 0.05), T, bev=0.01, seg=1))
        for y in (-0.70, 0.20):
            p.append(beam('step_leg', (sx * 0.82, y, 0.62), (sx * 0.92, y, 0.54), 0.025, T, sides=4))
        p.append(box('door_line', (sx * 0.865, 0.08, 0.95), (0.01, 0.015, 0.62), T))
        p.append(box('door_handle', (sx * 0.87, -0.10, 1.18), (0.02, 0.12, 0.03), T))
        p.append(box('side_stripe', (sx * 0.866, -0.20, 1.14), (0.012, 1.70, 0.04), Cr))
        p.append(box('bed_stripe', (sx * 0.895, 1.52, 1.14), (0.012, 1.30, 0.04), Cr))
    p.append(box('chassis', (0, 0.0, 0.50), (1.10, 4.20, 0.16), T))
    for wy in (YF, YR):
        p.append(cyl('axle', 0.08, 1.70, 8, (0, wy, R), 'X', T))
        p.append(box('diff', (0, wy, R), (0.30, 0.26, 0.26), Me, bev=0.03, seg=1))
    p += side_mirrors(M, 1.02, -0.52, 1.44, 0.86)
    body = join(p, 'car')
    w = build_wheel(M, 'wheel', R, 0.38, style='mud', tread_n=12, rim_mat=M['Rim'])
    wheels = attach_wheels(body, [('wheel_FL', w, WX, YF, R), ('wheel_FR', w, -WX, YF, R),
                                  ('wheel_RL', w, WX, YR, R), ('wheel_RR', w, -WX, YR, R)])
    return body, wheels


# ================================================================ BUGGY
def build_buggy():
    M = base_mats(body='#FF7A2F', rim='#FFF6E3')
    M['Seat'] = make_mat('Seat', '#3C3F4A', rough=0.85)
    B, Cr, T, Me = M['Body'], M['Cream'], M['Trim'], M['Metal']
    RF, RR = 0.38, 0.48
    WXF, WXR, YF, YR = 0.82, 0.86, -1.22, 1.08
    p = []
    # floor pan + fibreglass tub: wedge nose, low sides, raised tail over the engine
    p.append(box('pan', (0, 0.0, 0.36), (1.06, 2.90, 0.08), T))
    p.append(poly_prism('nose', [(-1.86, 0.38), (-0.60, 0.38), (-0.60, 0.88), (-1.45, 0.82), (-1.88, 0.62)], -0.56, 0.56, B, bev=0.06, seg=2))
    p.append(frustum('nose_bulge', (0.42, -1.60, -0.70, 0.80), (0.34, -1.50, -0.74, 0.90), B, bev=0.03, seg=1))
    for sx in (-1, 1):
        p.append(poly_prism('side', [(-0.62, 0.38), (0.72, 0.38), (0.72, 0.66), (-0.62, 0.84)], sx * 0.48, sx * 0.62, B, bev=0.04, seg=1))
        # front fenders: body-colour half arches hugging the exposed wheels
        p.append(arch('fender_f', YF, RF, sx * WXF - 0.15, sx * WXF + 0.15, 0.44, 0.52, B, seg=6, a0=10, a1=170, bev=0.02))
        p.append(arch('fender_r', YR, RR, sx * WXR - 0.22, sx * WXR + 0.22, 0.54, 0.60, T, seg=6, a0=20, a1=150, bev=0.015))
    p.append(poly_prism('tail', [(0.62, 0.38), (1.72, 0.38), (1.74, 0.66), (1.50, 0.80), (0.62, 0.72)], -0.50, 0.50, B, bev=0.05, seg=2))
    # cream racing stripe + number board
    p.append(box('nose_stripe', (0, -1.18, 0.86), (0.22, 0.98, 0.012), Cr))
    p.append(poly_prism('nose_stripe_f', [(-1.88, 0.62), (-1.86, 0.62), (-1.43, 0.835), (-1.45, 0.835)], -0.11, 0.11, Cr))
    for sx in (-1, 1):
        p.append(cyl('roundel', 0.16, 0.02, 12, (sx * 0.625, 0.05, 0.58), 'X', Cr))
        p.append(cyl('roundel_dot', 0.07, 0.03, 8, (sx * 0.628, 0.05, 0.58), 'X', T))
    # headlights on the nose + nerf bar
    for sx in (-1, 1):
        p.append(cyl('hl_can', 0.11, 0.14, 10, (sx * 0.30, -1.50, 0.98), 'Y', T, bev=0.01))
        p.append(cyl('headlight', 0.085, 0.14, 10, (sx * 0.30, -1.515, 0.98), 'Y', M['Headlight']))
        p.append(beam('hl_post', (sx * 0.30, -1.48, 0.84), (sx * 0.30, -1.48, 0.90), 0.025, T, sides=4))
    p.append(beam('nerf_lo', (-0.60, -1.98, 0.48), (0.60, -1.98, 0.48), 0.04, Cr))
    for sx in (-1, 1):
        p.append(beam('nerf_side', (sx * 0.60, -1.98, 0.48), (sx * 0.52, -1.70, 0.44), 0.04, Cr))
        p.append(beam('nerf_up', (sx * 0.40, -1.98, 0.48), (sx * 0.30, -1.90, 0.70), 0.035, Cr))
    p.append(beam('nerf_top', (-0.30, -1.90, 0.70), (0.30, -1.90, 0.70), 0.035, Cr))
    # cockpit: seats, steering wheel, small windscreen
    for sx in (-1, 1):
        x = sx * 0.24
        p.append(box('seat_base', (x, 0.18, 0.50), (0.40, 0.44, 0.14), M['Seat'], bev=0.04, seg=1))
        p.append(poly_prism('seat_back', [(0.38, 0.46), (0.52, 0.46), (0.62, 1.12), (0.48, 1.12)], x - 0.19, x + 0.19, M['Seat'], bev=0.04, seg=1))
        p.append(box('headrest', (x, 0.57, 1.20), (0.24, 0.10, 0.14), M['Seat'], bev=0.03, seg=1))
    p.append(beam('column', (0.24, -0.50, 0.80), (0.24, -0.20, 0.92), 0.025, T, sides=4))
    wheel_ring = cyl('steer_ring', 0.15, 0.03, 12, (0.24, -0.20, 0.96), 'Y', T)
    wheel_ring.data.transform(Matrix.Translation((0.24, -0.20, 0.96)) @ Matrix.Rotation(math.radians(-25), 4, 'X') @ Matrix.Translation((-0.24, 0.20, -0.96)))
    p.append(wheel_ring)
    p.append(frustum('screen', (0.46, -0.66, -0.62, 0.86), (0.44, -0.52, -0.48, 1.16), M['Glass']))
    p.append(beam('screen_top', (-0.46, -0.50, 1.17), (0.46, -0.50, 1.17), 0.025, T, sides=4))
    # roll cage (cream tubes)
    cage = M['Cream']
    hoop_y, hoop_top = 0.72, 1.62
    for sx in (-1, 1):
        p.append(beam('hoop_side', (sx * 0.55, hoop_y, 0.62), (sx * 0.46, hoop_y, hoop_top), 0.045, cage))
        p.append(beam('roof_rail', (sx * 0.46, hoop_y, hoop_top), (sx * 0.44, -0.30, 1.56), 0.04, cage))
        p.append(beam('a_tube', (sx * 0.44, -0.30, 1.56), (sx * 0.58, -0.68, 0.84), 0.04, cage))
        p.append(beam('back_brace', (sx * 0.46, hoop_y, hoop_top), (sx * 0.42, 1.55, 0.78), 0.035, cage))
    p.append(beam('hoop_top', (-0.46, hoop_y, hoop_top), (0.46, hoop_y, hoop_top), 0.045, cage))
    p.append(beam('front_top', (-0.44, -0.30, 1.56), (0.44, -0.30, 1.56), 0.04, cage))
    p.append(beam('hoop_x', (-0.46, hoop_y, hoop_top), (0.55, hoop_y, 0.66), 0.035, cage))
    p.append(box('roof_panel', (0, 0.22, 1.64), (0.86, 0.96, 0.04), T, bev=0.01, seg=1))
    for x in (-0.24, 0.0, 0.24):
        p.append(cyl('roof_lamp', 0.07, 0.07, 8, (x, -0.30, 1.66), 'Y', T))
        p.append(cyl('roof_lamp_l', 0.055, 0.075, 8, (x, -0.31, 1.66), 'Y', M['Headlight']))
    # exposed engine at the back: block, twin air filters, curling exhausts
    p.append(box('engine', (0, 1.22, 0.92), (0.66, 0.56, 0.34), Me, bev=0.04, seg=1))
    for x in (-0.18, 0.18):
        p.append(cyl('filter', 0.12, 0.10, 10, (x, 1.18, 1.14), 'Z', T))
        p.append(cyl('filter_top', 0.09, 0.03, 10, (x, 1.18, 1.205), 'Z', M['TailLight']))
    for sx in (-1, 1):
        p.append(beam('pipe1', (sx * 0.22, 1.48, 0.86), (sx * 0.26, 1.78, 0.90), 0.04, Me))
        p.append(beam('pipe2', (sx * 0.26, 1.78, 0.90), (sx * 0.28, 1.92, 1.12), 0.04, Me))
        p.append(cyl('pipe_tip', 0.05, 0.10, 8, (sx * 0.28, 1.94, 1.16), 'Z', T))
        p.append(box('taillight', (sx * 0.42, 1.745, 0.56), (0.12, 0.04, 0.10), M['TailLight']))
    p.append(box('rear_bar', (0, 1.80, 0.46), (1.10, 0.08, 0.08), T, bev=0.02, seg=1))
    # suspension arms out to the exposed wheels
    for (wx, wy, r) in ((WXF, YF, RF), (WXR, YR, RR)):
        for sx in (-1, 1):
            p.append(beam('arm_lo', (sx * 0.45, wy - 0.12, 0.40), (sx * (wx - 0.12), wy, r - 0.08), 0.03, T, sides=4))
            p.append(beam('arm_hi', (sx * 0.45, wy + 0.10, 0.60), (sx * (wx - 0.12), wy, r + 0.06), 0.03, T, sides=4))
            p.append(beam('shock', (sx * 0.50, wy + 0.06, 0.92), (sx * (wx - 0.18), wy, r + 0.02), 0.04, M['Amber'], sides=6))
    p += side_mirrors(M, 0.60, -0.36, 1.22, 0.44, body_mat=T)
    body = join(p, 'car')
    wf = build_wheel(M, 'wheel_f', RF, 0.24, style='rally', tread_n=12)
    wr = build_wheel(M, 'wheel_r', RR, 0.42, style='mud', tread_n=14, face_style='rally')
    wheels = attach_wheels(body, [('wheel_FL', wf, WXF, YF, RF), ('wheel_FR', wf, -WXF, YF, RF),
                                  ('wheel_RL', wr, WXR, YR, RR), ('wheel_RR', wr, -WXR, YR, RR)])
    return body, wheels


BUILDERS = {'hatch': build_hatch, 'muscle': build_muscle, 'pickup': build_pickup, 'buggy': build_buggy}


def export(body, wheels, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in [body] + wheels:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_apply=True,
        export_cameras=False, export_lights=False, export_yup=True,
        export_texcoords=False, export_normals=False, export_materials='EXPORT',
        export_animations=False)
    return os.path.getsize(path)


def render_views(out_dir, prefix, res=(720, 480), samples=16,
                 views=('front34', 'rear34', 'side')):
    """Quick Cycles review renders in car.py's golden-hour scene (smaller and cheaper than car.py --render)."""
    os.makedirs(out_dir, exist_ok=True)
    scn = bpy.context.scene
    world = bpy.data.worlds.new('World')
    scn.world = world
    try:
        world.use_nodes = True
    except Exception:
        pass
    world.node_tree.nodes.get('Background').inputs['Color'].default_value = C.hex_rgba('#F6C98F')
    world.node_tree.nodes.get('Background').inputs['Strength'].default_value = 1.3
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=60)
    bm_obj('ground', bm, make_mat('Ground', '#E8D9AE', rough=0.95))
    for nm, energy, col, rot in (('sun', 5.0, (1.0, 0.80, 0.58), (58, 0, -35)), ('fill', 0.8, (1.0, 0.62, 0.55), (60, 0, 150))):
        ld = bpy.data.lights.new(nm, 'SUN')
        ld.energy, ld.color = energy, col
        lo = bpy.data.objects.new(nm, ld)
        scn.collection.objects.link(lo)
        lo.rotation_euler = tuple(math.radians(a) for a in rot)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    cam.data.lens = 50
    scn.collection.objects.link(cam)
    scn.camera = cam
    scn.render.resolution_x, scn.render.resolution_y = res
    scn.render.engine = 'CYCLES'
    scn.cycles.device = 'CPU'
    scn.cycles.samples = samples
    try:
        scn.cycles.use_denoising = True
        scn.view_settings.view_transform = 'AgX'
        scn.view_settings.look = 'AgX - Punchy'
    except Exception:
        pass
    all_views = {
        'front34': ((5.6, -7.0, 2.6), (0, -0.1, 0.8)),
        'rear34': ((-5.6, 7.0, 3.0), (0, 0.1, 0.8)),
        'side': ((10.0, 0.0, 1.2), (0, 0.0, 0.8)),
        'top': ((0.01, 0.0, 12.0), (0, 0, 0)),
    }
    for name in views:
        pos, tgt = all_views[name]
        cam.location = pos
        C.look_at(cam, tgt)
        scn.render.filepath = os.path.join(out_dir, f'{prefix}_{name}.png')
        bpy.ops.render.render(write_still=True)
        print('rendered', scn.render.filepath)


if __name__ == '__main__':
    args = [a for a in sys.argv[1:]]
    render_dir = None
    if '--render' in args:
        i = args.index('--render')
        render_dir = args[i + 1]
        del args[i:i + 2]
    ids = [a for a in args if a in BUILDERS] or list(BUILDERS)
    for cid in ids:
        C.reset()
        body, wheels = BUILDERS[cid]()
        wt = 0
        for w in wheels:
            wt += tri_count([w])
        size = export(body, wheels, os.path.join(OUT_DIR, f'{cid}.glb'))
        print(f'{cid}: triangles body {tri_count([body])} wheels {wt} total {tri_count([body]) + wt}, {size} bytes')
        if render_dir:
            render_views(render_dir, cid)
