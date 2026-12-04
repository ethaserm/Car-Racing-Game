"""Builds the stylised low-poly rally car and exports client/public/models/car.glb.

Run headless:  python3 tools/blender/car.py [--render OUT_DIR]

Blender convention used while modelling: car front points to -Y, up is +Z,
left side of the car is +X. The glTF exporter (+Y up) maps Blender (x, y, z)
to glTF (x, z, -y), so the car's front ends up facing glTF +Z and the ground
contact plane is y = 0.

Hierarchy in the GLB:
  car            (body mesh, origin at ground centre, materials Body/Cream/Trim/...)
    wheel_FL     (origin at hub, +X/-Y in Blender = front-left)
    wheel_FR
    wheel_RL
    wheel_RR
"""
import math
import os
import sys

import bpy  # noqa: E402  (must be imported before bmesh/mathutils)
import bmesh
from mathutils import Matrix, Quaternion, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT_GLB = os.path.join(ROOT, 'client', 'public', 'models', 'car.glb')

WHEEL_R = 0.42          # must match the 0.42 used for spin in game.ts
WHEEL_X = 0.84
WHEEL_Y_FRONT = -1.32
WHEEL_Y_REAR = 1.30


# ---------------------------------------------------------------- helpers
def srgb_to_lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def hex_rgba(h):
    h = h.lstrip('#')
    return tuple(srgb_to_lin(int(h[i:i + 2], 16) / 255) for i in (0, 2, 4)) + (1.0,)


def make_mat(name, hexcol, rough=0.6, metal=0.0, emit=None, emit_strength=0.0):
    m = bpy.data.materials.new(name)
    try:
        m.use_nodes = True
    except Exception:
        pass
    col = hex_rgba(hexcol)
    m.diffuse_color = col
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = col
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    if emit:
        bsdf.inputs['Emission Color'].default_value = hex_rgba(emit)
        bsdf.inputs['Emission Strength'].default_value = emit_strength
    return m


def link(name, me):
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def bm_obj(name, bm, mat):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    for p in me.polygons:
        p.use_smooth = False
    return link(name, me)


def apply_mods(ob):
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    if old.users == 0:
        bpy.data.meshes.remove(old)
    for p in me.polygons:
        p.use_smooth = False
    return ob


def bevel(ob, width, seg=2, angle=40.0):
    if width <= 0:
        return ob
    m = ob.modifiers.new('Bevel', 'BEVEL')
    m.width = width
    m.segments = seg
    m.limit_method = 'ANGLE'
    m.angle_limit = math.radians(angle)
    m.profile = 0.5
    try:
        m.clamp_overlap = True
    except Exception:
        pass
    return apply_mods(ob)


def box(name, center, size, mat, bev=0.0, seg=2):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co = Vector((v.co.x * size[0] + center[0], v.co.y * size[1] + center[1], v.co.z * size[2] + center[2]))
    return bevel(bm_obj(name, bm, mat), bev, seg)


def frustum(name, bot, top, mat, bev=0.0, seg=2):
    """bot/top = (half_x, y0, y1, z). Builds a tapered block (y0 = front)."""
    bm = bmesh.new()
    vs = []
    for (hx, y0, y1, z) in (bot, top):
        vs += [bm.verts.new((-hx, y0, z)), bm.verts.new((hx, y0, z)),
               bm.verts.new((hx, y1, z)), bm.verts.new((-hx, y1, z))]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    for idx in f:
        bm.faces.new([vs[i] for i in idx])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bevel(bm_obj(name, bm, mat), bev, seg)


def poly_prism(name, profile_yz, x0, x1, mat, bev=0.0, seg=2):
    """Extrude a convex Y/Z side profile across X from x0 to x1."""
    bm = bmesh.new()
    a = [bm.verts.new((x0, y, z)) for (y, z) in profile_yz]
    b = [bm.verts.new((x1, y, z)) for (y, z) in profile_yz]
    n = len(profile_yz)
    bm.faces.new(a)
    bm.faces.new(list(reversed(b)))
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([a[i], a[j], b[j], b[i]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bevel(bm_obj(name, bm, mat), bev, seg)


def cyl(name, r, depth, sides, center, axis, mat, bev=0.0, seg=1, r2=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=sides,
                          radius1=r, radius2=r if r2 is None else r2, depth=depth)
    if axis == 'X':
        rot = Matrix.Rotation(math.pi / 2, 4, 'Y')
    elif axis == 'Y':
        rot = Matrix.Rotation(-math.pi / 2, 4, 'X')
    else:
        rot = Matrix.Identity(4)
    bmesh.ops.transform(bm, matrix=Matrix.Translation(center) @ rot, verts=bm.verts)
    return bevel(bm_obj(name, bm, mat), bev, seg)


def beam(name, p1, p2, r, mat, sides=6):
    p1, p2 = Vector(p1), Vector(p2)
    d = p2 - p1
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=sides, radius1=r, radius2=r, depth=d.length)
    q = d.normalized().to_track_quat('Z', 'Y')
    bmesh.ops.transform(bm, matrix=Matrix.Translation((p1 + p2) / 2) @ q.to_matrix().to_4x4(), verts=bm.verts)
    return bm_obj(name, bm, mat)


def arch(name, cy, cz, x0, x1, r_in, r_out, mat, seg=7, a0=-8.0, a1=188.0, bev=0.02):
    """Fender flare: half ring in the Y/Z plane around a wheel, extruded across X."""
    bm = bmesh.new()
    rings = []
    for i in range(seg + 1):
        a = math.radians(a0 + (a1 - a0) * i / seg)
        cy_, sz = math.cos(a), math.sin(a)
        ring = []
        for x in (x0, x1):
            for r in (r_in, r_out):
                ring.append(bm.verts.new((x, cy + cy_ * r, cz + sz * r)))
        rings.append(ring)  # [x0 in, x0 out, x1 in, x1 out]
    for i in range(seg):
        A, B = rings[i], rings[i + 1]
        bm.faces.new([A[1], B[1], B[3], A[3]])  # outer
        bm.faces.new([A[0], A[2], B[2], B[0]])  # inner
        bm.faces.new([A[0], B[0], B[1], A[1]])  # side x0
        bm.faces.new([A[2], A[3], B[3], B[2]])  # side x1
    for R in (rings[0], rings[-1]):
        bm.faces.new([R[0], R[1], R[3], R[2]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return bevel(bm_obj(name, bm, mat), bev, 1)


def join(objs, name):
    bpy.ops.object.select_all(action='DESELECT')
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    ob.name = name
    ob.data.name = name
    return ob


def mirror_x(ob):
    """Duplicate an object mirrored across X (baked into the mesh data)."""
    me = ob.data.copy()
    me.transform(Matrix.Scale(-1, 4, (1, 0, 0)))
    me.flip_normals()
    return link(ob.name + '_m', me)


def both(fn):
    o = fn()
    return [o, mirror_x(o)]


# ---------------------------------------------------------------- scene
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def build():
    M = {
        'Body': make_mat('Body', '#F2543D', rough=0.45),
        'Cream': make_mat('Cream', '#FFF6E3', rough=0.55),
        'Trim': make_mat('Trim', '#2B2B2B', rough=0.7),
        'Glass': make_mat('Glass', '#2E3F55', rough=0.12, metal=0.1),
        'Tyre': make_mat('Tyre', '#262626', rough=0.9),
        'Rim': make_mat('Rim', '#FFF6E3', rough=0.4),
        'Metal': make_mat('Metal', '#B9BEC4', rough=0.3, metal=0.6),
        'Headlight': make_mat('Headlight', '#FFF4CF', rough=0.2, emit='#FFF0C2', emit_strength=2.0),
        'TailLight': make_mat('TailLight', '#E0201B', rough=0.3, emit='#FF2A1A', emit_strength=2.0),
        'Amber': make_mat('Amber', '#FFB238', rough=0.3, emit='#FFA020', emit_strength=1.0),
    }
    B, C, T = M['Body'], M['Cream'], M['Trim']
    parts = []

    # ---- main tub (side profile extruded across the width)
    tub_profile = [(-1.98, 0.52), (1.86, 0.52), (1.90, 0.70), (1.88, 1.04),
                   (-1.92, 1.04), (-2.02, 0.86), (-2.02, 0.62)]
    parts.append(poly_prism('tub', tub_profile, -0.80, 0.80, B, bev=0.07, seg=2))
    # hood hump
    parts.append(frustum('hood', (0.74, -1.92, -0.40, 1.00), (0.64, -1.80, -0.44, 1.13), B, bev=0.05, seg=2))
    # cream hood stripes
    for x in (-0.17, 0.17):
        parts.append(box('hood_stripe', (x, -1.12, 1.132), (0.16, 1.28, 0.012), C))
    # hood scoop
    parts.append(frustum('scoop', (0.22, -1.05, -0.62, 1.12), (0.18, -0.98, -0.66, 1.21), T, bev=0.02, seg=1))

    # ---- cabin: glass block, pillars, roof
    parts.append(frustum('cabin_glass', (0.76, -0.42, 1.62, 1.02), (0.68, 0.02, 1.54, 1.56), M['Glass']))
    pil = 0.055
    for sx in (-1, 1):
        parts.append(beam('a_pillar', (sx * 0.775, -0.43, 1.04), (sx * 0.695, 0.0, 1.58), pil, B))
        parts.append(beam('b_pillar', (sx * 0.77, 0.58, 1.04), (sx * 0.70, 0.58, 1.58), pil, B))
        parts.append(beam('c_pillar', (sx * 0.765, 1.62, 1.04), (sx * 0.695, 1.55, 1.58), pil * 1.6, B))
        parts.append(beam('belt', (sx * 0.78, -0.42, 1.06), (sx * 0.78, 1.62, 1.06), 0.04, B))
    # windscreen frame bottom + rear frame
    parts.append(beam('cowl', (-0.77, -0.43, 1.05), (0.77, -0.43, 1.05), 0.05, T))
    parts.append(box('roof', (0, 0.78, 1.60), (1.50, 1.66, 0.10), B, bev=0.04))
    for x in (-0.17, 0.17):
        parts.append(box('roof_stripe', (x, 0.78, 1.656), (0.16, 1.5, 0.012), C))
    # rear tailgate deck behind cabin
    parts.append(frustum('rear_deck', (0.78, 1.60, 1.86, 1.00), (0.74, 1.60, 1.82, 1.10), B, bev=0.03, seg=1))

    # ---- roof rack + light bar
    for sx in (-1, 1):
        parts.append(beam('rail', (sx * 0.64, 0.05, 1.76), (sx * 0.64, 1.45, 1.76), 0.03, T))
        for y in (0.15, 1.35):
            parts.append(beam('rail_foot', (sx * 0.64, y, 1.64), (sx * 0.64, y, 1.76), 0.025, T, sides=4))
    for y in (0.6, 1.0, 1.4):
        parts.append(beam('rack_x', (-0.64, y, 1.76), (0.64, y, 1.76), 0.022, T))
    parts.append(box('lightbar', (0, -0.02, 1.80), (1.30, 0.14, 0.15), T, bev=0.03, seg=1))
    for x in (-0.45, -0.15, 0.15, 0.45):
        parts.append(cyl('bar_lamp', 0.055, 0.03, 8, (x, -0.10, 1.80), 'Y', M['Headlight']))
    for sx in (-1, 1):
        parts.append(beam('bar_leg', (sx * 0.58, -0.02, 1.65), (sx * 0.58, -0.02, 1.74), 0.03, T))

    # ---- front end
    parts.append(box('grille', (0, -2.025, 0.80), (0.70, 0.05, 0.30), T, bev=0.015, seg=1))
    for x in (-0.24, -0.08, 0.08, 0.24):
        parts.append(box('grille_slot', (x, -2.045, 0.80), (0.07, 0.03, 0.24), B))
    for sx in (-1, 1):
        parts.append(cyl('hl_bezel', 0.15, 0.06, 12, (sx * 0.58, -2.02, 0.82), 'Y', T, bev=0.015))
        parts.append(cyl('headlight', 0.115, 0.06, 12, (sx * 0.58, -2.04, 0.82), 'Y', M['Headlight']))
        parts.append(box('indicator', (sx * 0.58, -2.03, 0.62), (0.16, 0.04, 0.06), M['Amber']))
    # front bumper + bull bar + skid plate
    parts.append(box('bumper_f', (0, -2.10, 0.50), (1.84, 0.18, 0.18), T, bev=0.05, seg=2))
    for sx in (-1, 1):
        parts.append(beam('bull_up', (sx * 0.42, -2.13, 0.58), (sx * 0.38, -2.10, 1.00), 0.035, T))
        parts.append(cyl('fog', 0.07, 0.05, 10, (sx * 0.72, -2.20, 0.52), 'Y', M['Headlight']))
    parts.append(beam('bull_top', (-0.40, -2.11, 0.98), (0.40, -2.11, 0.98), 0.035, T))
    parts.append(frustum('skid', (0.62, -2.02, -1.60, 0.36), (0.66, -2.08, -1.60, 0.46), M['Metal']))
    parts.append(box('plate_f', (0, -2.20, 0.47), (0.46, 0.02, 0.12), C, bev=0.008, seg=1))

    # ---- rear end
    parts.append(box('bumper_r', (0, 1.93, 0.50), (1.80, 0.16, 0.18), T, bev=0.05, seg=2))
    for sx in (-1, 1):
        parts.append(box('taillight', (sx * 0.70, 1.905, 0.80), (0.14, 0.05, 0.28), M['TailLight'], bev=0.02, seg=1))
        parts.append(box('tail_bezel', (sx * 0.70, 1.89, 0.80), (0.20, 0.04, 0.34), T))
    parts.append(box('plate_r', (0, 2.015, 0.48), (0.46, 0.02, 0.12), C, bev=0.008, seg=1))
    parts.append(cyl('exhaust', 0.055, 0.30, 10, (-0.52, 1.96, 0.38), 'Y', M['Metal']))
    parts.append(cyl('exhaust_tip', 0.035, 0.31, 8, (-0.52, 1.96, 0.38), 'Y', T))
    # spare tyre carrier
    parts.append(box('spare_mount', (0, 1.93, 1.08), (0.22, 0.10, 0.30), T, bev=0.02, seg=1))

    # ---- sides: fender flares, sliders, mirrors, roundels, steps
    for wy in (WHEEL_Y_FRONT, WHEEL_Y_REAR):
        parts += both(lambda: arch('flare', wy, WHEEL_R, 0.72, 1.03, 0.47, 0.57, T))

    for sx in (-1, 1):
        parts.append(beam('slider', (sx * 0.86, -0.78, 0.50), (sx * 0.86, 0.76, 0.50), 0.055, T, sides=6))
        parts.append(box('door_line', (sx * 0.805, 0.08, 0.78), (0.01, 0.015, 0.46), T))
        parts.append(box('door_handle', (sx * 0.81, 0.40, 0.94), (0.02, 0.14, 0.035), T))
        parts.append(cyl('roundel', 0.22, 0.02, 12, (sx * 0.807, -0.17, 0.78), 'X', C))
        parts.append(cyl('roundel_dot', 0.10, 0.03, 8, (sx * 0.810, -0.17, 0.78), 'X', T))
        parts.append(box('side_stripe', (sx * 0.805, 0.25, 0.98), (0.012, 3.0, 0.04), C))
        # mirror
        parts.append(beam('mirror_arm', (sx * 0.78, -0.36, 1.10), (sx * 0.96, -0.40, 1.16), 0.02, T))
        parts.append(box('mirror', (sx * 0.98, -0.40, 1.19), (0.08, 0.10, 0.14), B, bev=0.02, seg=1))
        parts.append(box('mirror_glass', (sx * 0.98, -0.345, 1.19), (0.06, 0.02, 0.10), M['Glass']))
    # mud flaps behind the rear wheels
    for sx in (-1, 1):
        parts.append(box('mudflap', (sx * 0.86, WHEEL_Y_REAR + 0.50, 0.33), (0.24, 0.025, 0.28), T))
    # snorkel on right side (-X)
    parts.append(beam('snorkel_lo', (-0.86, -1.05, 0.95), (-0.86, -0.50, 1.02), 0.05, T))
    parts.append(beam('snorkel_up', (-0.86, -0.50, 1.02), (-0.80, -0.36, 1.58), 0.05, T))
    parts.append(box('snorkel_head', (-0.80, -0.40, 1.62), (0.12, 0.18, 0.10), T, bev=0.02, seg=1))

    if os.environ.get('CAR_DEBUG'):
        from collections import Counter
        c = Counter()
        for o in parts:
            o.data.calc_loop_triangles()
            c[o.name.split('.')[0]] += len(o.data.loop_triangles)
        print(sorted(c.items(), key=lambda kv: -kv[1]))
    body = join(parts, 'car')

    # ---- wheels
    wheel = build_wheel(M)
    spare = build_wheel(M, name='spare')
    spare.matrix_world = Matrix.Translation((0, 2.13, 1.10)) @ Matrix.Rotation(math.pi / 2, 4, 'Z')
    spare.data.transform(spare.matrix_world)
    spare.matrix_world = Matrix.Identity(4)
    body = join([body, spare], 'car')

    wheels = []
    for name, x, y in (('wheel_FL', WHEEL_X, WHEEL_Y_FRONT), ('wheel_FR', -WHEEL_X, WHEEL_Y_FRONT),
                       ('wheel_RL', WHEEL_X, WHEEL_Y_REAR), ('wheel_RR', -WHEEL_X, WHEEL_Y_REAR)):
        w = link(name, wheel.data)
        w.location = (x, y, WHEEL_R)
        w.parent = body
        wheels.append(w)
    bpy.data.objects.remove(wheel, do_unlink=True)
    for w in wheels:
        w.data.name = 'wheel'
    return body, wheels


def build_wheel(M, name='wheel'):
    """Wheel centred at origin, axle along X, symmetric so it serves both sides."""
    parts = []
    W = 0.32
    parts.append(cyl('tyre', 0.36, W, 16, (0, 0, 0), 'X', M['Tyre']))
    # tread blocks: two staggered rows give a chunky, readable off-road tyre
    n = 12
    for row, x in enumerate((-0.078, 0.078)):
        for i in range(n):
            a = 2 * math.pi * (i + 0.5 * row) / n
            bm = bmesh.new()
            bmesh.ops.create_cube(bm, size=1.0)
            for v in bm.verts:
                # slightly tapered block (narrower at the top) for a moulded look
                t = 0.8 if v.co.z > 0 else 1.0
                v.co = Vector((v.co.x * 0.15, v.co.y * 0.15 * t, v.co.z * 0.08))
            # drop the hidden face that sits against the carcass
            bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.normal.z < -0.9], context='FACES_ONLY')
            mat = Matrix.Rotation(a, 4, 'X') @ Matrix.Translation((x, 0, 0.38))
            bmesh.ops.transform(bm, matrix=mat, verts=bm.verts)
            parts.append(bm_obj('tread', bm, M['Tyre']))
    # rim + hub details on both faces
    parts.append(cyl('rim', 0.25, W + 0.01, 12, (0, 0, 0), 'X', M['Rim']))
    for sx in (-1, 1):
        parts.append(cyl('rim_lip', 0.19, 0.02, 12, (sx * (W / 2 + 0.008), 0, 0), 'X', M['Trim']))
        parts.append(cyl('hub', 0.09, 0.06, 8, (sx * (W / 2 + 0.02), 0, 0), 'X', M['Rim'], r2=0.06))
        for k in range(3):
            a = 2 * math.pi * (k + 0.25) / 3
            parts.append(box('lug', (sx * (W / 2 + 0.025), math.cos(a) * 0.13, math.sin(a) * 0.13),
                             (0.03, 0.04, 0.04), M['Metal']))
    return join(parts, name)


def tri_count(objs):
    n = 0
    for o in objs:
        o.data.calc_loop_triangles()
        n += len(o.data.loop_triangles)
    return n


def export(body, wheels):
    os.makedirs(os.path.dirname(OUT_GLB), exist_ok=True)
    bpy.ops.object.select_all(action='DESELECT')
    for o in [body] + wheels:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=OUT_GLB, export_format='GLB', use_selection=True, export_apply=True,
        export_cameras=False, export_lights=False, export_yup=True,
        export_texcoords=False, export_normals=True, export_materials='EXPORT',
        export_animations=False)
    print('GLB', OUT_GLB, os.path.getsize(OUT_GLB), 'bytes')


# ---------------------------------------------------------------- review renders
def look_at(cam, target):
    d = Vector(target) - cam.location
    cam.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()


def render(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    scn = bpy.context.scene
    world = bpy.data.worlds.new('World')
    scn.world = world
    try:
        world.use_nodes = True
    except Exception:
        pass
    nt = world.node_tree
    bg = nt.nodes.get('Background')
    # sky gradient: coral near horizon, butter higher up
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].position = 0.0
    ramp.color_ramp.elements[0].color = hex_rgba('#F08A6C')
    ramp.color_ramp.elements[1].position = 0.6
    ramp.color_ramp.elements[1].color = hex_rgba('#FFE29A')
    nt.links.new(tc.outputs['Window'], sep.inputs[0])
    nt.links.new(sep.outputs['Y'], ramp.inputs[0])
    nt.links.new(ramp.outputs[0], bg.inputs['Color'])
    bg.inputs['Strength'].default_value = 1.4

    gmat = make_mat('Ground', '#B2D463', rough=0.95)
    rmat = make_mat('Road', '#E8D9AE', rough=0.95)
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=60)
    bm_obj('ground', bm, gmat)
    box('road', (0, 0, 0.002), (6.0, 60, 0.004), rmat)

    sun = bpy.data.lights.new('sun', 'SUN')
    sun.energy = 5.0
    sun.color = (1.0, 0.80, 0.58)
    sun.angle = math.radians(6)
    so = bpy.data.objects.new('sun', sun)
    scn.collection.objects.link(so)
    so.rotation_euler = (math.radians(58), 0, math.radians(-35))
    fill = bpy.data.lights.new('fill', 'SUN')
    fill.energy = 0.8
    fill.color = (1.0, 0.62, 0.55)
    fo = bpy.data.objects.new('fill', fill)
    scn.collection.objects.link(fo)
    fo.rotation_euler = (math.radians(60), 0, math.radians(150))

    cam_data = bpy.data.cameras.new('cam')
    cam_data.lens = 50
    cam = bpy.data.objects.new('cam', cam_data)
    scn.collection.objects.link(cam)
    scn.camera = cam

    scn.render.resolution_x = 1200
    scn.render.resolution_y = 800
    engine_ok = True
    try:
        scn.render.engine = 'CYCLES'
        scn.cycles.device = 'CPU'
        scn.cycles.samples = 48
        try:
            scn.cycles.use_denoising = True
            scn.cycles.denoiser = 'OPENIMAGEDENOISE'
        except Exception:
            pass
    except Exception as e:
        print('Cycles unavailable', e)
        engine_ok = False
    try:
        scn.view_settings.view_transform = 'AgX'
        scn.view_settings.look = 'AgX - Punchy'
    except Exception:
        try:
            scn.view_settings.view_transform = 'Standard'
        except Exception:
            pass

    views = {
        'front34': ((5.2, -6.6, 2.5), (0, -0.1, 0.85)),
        'rear34': ((-5.2, 6.6, 2.8), (0, 0.1, 0.85)),
        'side': ((9.5, 0.0, 1.3), (0, 0.0, 0.85)),
        'top34': ((-3.2, -5.0, 5.5), (0, 0, 0.7)),
    }
    for name, (pos, tgt) in views.items():
        cam.location = pos
        look_at(cam, tgt)
        scn.render.filepath = os.path.join(out_dir, f'car_{name}.png')
        try:
            bpy.ops.render.render(write_still=True)
        except Exception as e:
            if not engine_ok:
                raise
            print('Cycles render failed, switching to Workbench', e)
            scn.render.engine = 'BLENDER_WORKBENCH'
            engine_ok = False
            bpy.ops.render.render(write_still=True)
        print('rendered', scn.render.filepath)


if __name__ == '__main__':
    reset()
    body, wheels = build()
    print('triangles body', tri_count([body]), 'wheel', tri_count([wheels[0]]),
          'total', tri_count([body]) + 4 * tri_count([wheels[0]]))
    export(body, wheels)
    if '--render' in sys.argv:
        render(sys.argv[sys.argv.index('--render') + 1])
