"""Original low-poly spacecraft, one per agent, each with its own silhouette. Ran under Blender 5.3.1.

    blender -b --factory-startup -t 2 -P art/universe/blender/gen_ships.py -- --out art/universe/export --render art/universe/renders

The nose points along -Y in Blender, which is +Z in glTF (so Object3D.lookAt aims it). Up is +Z in Blender, +Y in glTF.
Each ship exports Hull_LOD0, Glow_LOD0, Hull_LOD1 and Glow_LOD1 (LOD1 is a simpler build, not a decimation, so colours
and shapes stay clean). Budgets are in art_direction.SHIP_TRIS and are asserted. Colour is vertex colour; glow is emissive.
"""
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import bmesh  # noqa: E402
import bpy  # noqa: E402
from mathutils import Matrix, Vector  # noqa: E402

from art_direction import SHIP_TRIS, SHIPS  # noqa: E402
from common import clear_scene, colour, material, new_object  # noqa: E402
from landmarks import ball, beam, torus  # noqa: E402
from render import setup_rig  # noqa: E402

tau = math.tau


class Builder:
    def __init__(self, name, lod):
        self.name, self.lod = name, lod
        self.hull, self.glow = bmesh.new(), bmesh.new()
        self.col = self.hull.loops.layers.color.new("Col")

    def seg(self, n):
        return max(4, n // 2) if self.lod else n

    def paint(self, faces, hexv):
        c = colour(hexv)
        for f in faces:
            for lp in f.loops:
                lp[self.col] = c

    def add(self, fn, hexv=None, glow=False):
        bm = self.glow if glow else self.hull
        before = set(bm.faces)
        fn(bm)
        if not glow:
            self.paint([f for f in bm.faces if f not in before], hexv)


def bx(b, c, cx, cy, cz, sx, sy, sz, rot=0.0):
    b.add(lambda bm: bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation((cx, cy, cz)) @ Matrix.Rotation(rot, 4, "Z") @ Matrix.Diagonal((sx, sy, sz, 1.0))), c)


def gbx(b, cx, cy, cz, sx, sy, sz):
    b.add(lambda bm: bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation((cx, cy, cz)) @ Matrix.Diagonal((sx, sy, sz, 1.0))), glow=True)


def cyl_y(b, c, r_nose, r_tail, y0, y1, x=0.0, z=0.0, seg=10, glow=False, cap=True):
    """A cylinder or cone along Y from y0 (nose side) to y1 (tail side)."""
    m = Matrix.Translation((x, (y0 + y1) / 2, z)) @ Matrix.Rotation(math.pi / 2, 4, "X")
    b.add(lambda bm: bmesh.ops.create_cone(bm, cap_ends=cap, cap_tris=False, segments=b.seg(seg), radius1=r_tail, radius2=r_nose, depth=abs(y1 - y0), matrix=m), c, glow)


def cyl_z(b, c, r1, r2, h, x, y, z, seg=10, glow=False):
    m = Matrix.Translation((x, y, z + h / 2))
    b.add(lambda bm: bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=b.seg(seg), radius1=r1, radius2=r2, depth=h, matrix=m), c, glow)


def sph(b, c, r, x, y, z, seg=10, glow=False, sy=1.0):
    def f(bm):
        bmesh.ops.create_uvsphere(bm, u_segments=b.seg(seg), v_segments=max(3, b.seg(seg) // 2), radius=r, matrix=Matrix.Translation((x, y, z)) @ Matrix.Diagonal((1, sy, 1, 1)))
    b.add(f, c, glow)


def bar(b, c, p, q, t):
    b.add(lambda bm: beam(bm, p, q, t), c)


def panel(b, c, pts, origin, u, v, t):
    """A thin slab: pts are (a, b) in the plane spanned by u and v at origin, t thick along u x v."""
    u, v, o = Vector(u), Vector(v), Vector(origin)
    w = u.cross(v).normalized() * (t / 2)

    def f(bm):
        top = [bm.verts.new(o + u * a + v * d + w) for a, d in pts]
        bot = [bm.verts.new(o + u * a + v * d - w) for a, d in pts]
        bm.faces.new(top)
        bm.faces.new(list(reversed(bot)))
        n = len(pts)
        for i in range(n):
            j = (i + 1) % n
            bm.faces.new((top[i], bot[i], bot[j], top[j]))
    b.add(f, c)


def loft(b, sections, colours, seg=10, exp=2.0, caps=(True, True)):
    """A fuselage from rings. sections: (y, half_width, half_height, centre_z). colours: one per interval (or one for all)."""
    seg = b.seg(seg)
    cols = colours if isinstance(colours, list) else [colours] * (len(sections) - 1)

    def ring(bm, y, hw, hh, cz):
        out = []
        for i in range(seg):
            a = tau * (i + 0.5) / seg
            cs, sn = math.cos(a), math.sin(a)
            x = max(hw, 0.008) * math.copysign(abs(cs) ** (2 / exp), cs)
            z = cz + max(hh, 0.008) * math.copysign(abs(sn) ** (2 / exp), sn)
            out.append(bm.verts.new((x, y, z)))
        return out
    bm = b.hull
    rings = [ring(bm, *s) for s in sections]
    for k in range(len(rings) - 1):
        faces = []
        for i in range(seg):
            j = (i + 1) % seg
            faces.append(bm.faces.new((rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i])))
        b.paint(faces, cols[k])
    if caps[0]:
        b.paint([bm.faces.new(rings[0])], cols[0])
    if caps[1]:
        b.paint([bm.faces.new(list(reversed(rings[-1])))], cols[-1])


def mirror(fn):
    for s in (-1, 1):
        fn(s)


# ----------------------------------------------------------------------------------------------------------------- ships
def build_ozo(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    loft(b, [(-1.1, 0.03, 0.03, 0.05), (-0.85, 0.15, 0.13, 0.07), (-0.4, 0.26, 0.21, 0.1)], [hull, hull], 10, 2.4, (True, False))
    loft(b, [(-0.4, 0.26, 0.21, 0.1), (0.4, 0.3, 0.25, 0.1), (0.9, 0.25, 0.21, 0.1)], [trim, trim], 10, 2.4, (False, True))
    for s in (-1, 1):   # swept delta wings, blue tips, gold stripe
        panel(b, trim, [(0.22, -0.25), (1.25, 0.72), (1.25, 0.92), (0.26, 0.9)], (s * 0.0, 0, 0.04), (s, 0, 0), (0, 1, 0), 0.06)
        panel(b, hull, [(1.0, 0.5), (1.25, 0.72), (1.25, 0.92), (1.02, 0.9)], (0, 0, 0.04), (s, 0, 0), (0, 1, 0), 0.07)
        bx(b, acc, s * 0.62, 0.52, 0.09, 0.5, 0.05, 0.02, s * 0.0)
    panel(b, hull, [(0.3, 0.0), (0.76, 0.55), (0.95, 0.55), (0.95, 0.0)], (0, 0, 0.3), (0, 1, 0), (0, 0, 1), 0.05)  # tail fin
    cyl_y(b, dark, 0.1, 0.12, 0.9, 1.05, -0.12, 0.08, 8)
    cyl_y(b, dark, 0.1, 0.12, 0.9, 1.05, 0.12, 0.08, 8)
    cyl_y(b, dark, 0.12, 0.14, 0.9, 1.08, 0.0, 0.2, 8)
    for x, z in ((-0.12, 0.08), (0.12, 0.08), (0.0, 0.2)):
        cyl_y(b, None, 0.07, 0.07, 1.05, 1.1, x, z, 8, glow=True)
    gbx(b, 0, -0.7, 0.2, 0.2, 0.22, 0.05)    # cockpit glass


def build_claude(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    bx(b, hull, 0, 0.15, 0.1, 0.95, 1.5, 0.5)                      # blocky hull
    bx(b, trim, 0, 0.2, 0.39, 0.7, 1.1, 0.07)                      # cream deck
    bx(b, trim, -0.2, -0.68, 0.3, 0.42, 0.4, 0.34)                 # offset cab
    gbx(b, -0.2, -0.89, 0.34, 0.3, 0.03, 0.14)
    for s in (-1, 1):                                              # twin engine barrels
        cyl_y(b, dark, 0.2, 0.24, 0.9, 1.15, s * 0.3, 0.12, 10)
        cyl_y(b, acc, 0.22, 0.22, 0.6, 0.9, s * 0.3, 0.12, 10)
        cyl_y(b, None, 0.16, 0.16, 1.15, 1.2, s * 0.3, 0.12, 8, glow=True)
        # crane arm: shoulder, upper arm, forearm, claw
        p0, p1, p2 = (s * 0.55, -0.45, 0.3), (s * 0.85, -1.0, 0.75), (s * 0.7, -1.4, 0.4)
        sph(b, trim, 0.1, *p0, seg=8)
        bar(b, acc, p0, p1, 0.1)
        sph(b, trim, 0.08, *p1, seg=8)
        bar(b, acc, p1, p2, 0.08)
        bx(b, dark, p2[0] - s * 0.06, p2[1] - 0.04, p2[2], 0.05, 0.12, 0.16)
        bx(b, dark, p2[0] + s * 0.06, p2[1] - 0.04, p2[2], 0.05, 0.12, 0.16)
        bx(b, acc, s * 0.5, 0.35, 0.0, 0.14, 0.7, 0.3)             # side tool pod
    cyl_z(b, dark, 0.07, 0.09, 0.9, 0.25, 0.4, 0.42, 6)             # top jib crane
    bar(b, acc, (0.25, 0.4, 1.3), (0.25, 1.05, 1.3), 0.06)
    bar(b, acc, (0.25, 0.4, 1.3), (-0.2, 0.0, 1.2), 0.05)
    gbx(b, 0.25, 1.05, 1.22, 0.05, 0.05, 0.12)


def build_chatgpt(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    cyl_y(b, hull, 0.45, 0.45, -0.4, 0.7, 0, 0.3, 6)               # hexagonal body
    cyl_y(b, trim, 0.06, 0.45, -1.15, -0.4, 0, 0.3, 6)             # hex nose
    cyl_y(b, dark, 0.45, 0.34, 0.7, 1.0, 0, 0.3, 6)                # charcoal stern
    cyl_y(b, None, 0.24, 0.24, 1.0, 1.06, 0, 0.3, 6, glow=True)
    for ang in (90, 210, 330):                                      # three triangular fins on the flat faces
        a = math.radians(ang)
        d = Vector((math.cos(a), 0, math.sin(a)))
        panel(b, trim, [(0.42, 0.25), (1.05, 0.95), (0.42, 0.95)], (0, 0, 0.3), d, (0, 1, 0), 0.05)
    ring = 0.78                                                     # a hex analysis ring, linked by struts
    pts = [(math.cos(tau * i / 6 + tau / 12) * ring, 0.0, 0.3 + math.sin(tau * i / 6 + tau / 12) * ring) for i in range(6)]
    for i in range(6):
        bar(b, dark, pts[i], pts[(i + 1) % 6], 0.06)
    for i in (0, 2, 4):
        bar(b, dark, pts[i], (pts[i][0] * 0.5, 0.0, 0.3 + (pts[i][2] - 0.3) * 0.5), 0.05)
    gbx(b, 0, -0.55, 0.62, 0.22, 0.3, 0.04)                         # window strip
    sph(b, acc, 0.09, 0, -1.17, 0.3, 6)


def build_codex(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    for s in (-1, 1):                                               # an H frame: two slim pods and a cross truss
        cyl_y(b, trim, 0.05, 0.13, -0.7, -0.3, s * 0.34, 0.1, 8)
        cyl_y(b, hull, 0.13, 0.13, -0.3, 0.5, s * 0.34, 0.1, 8)
        cyl_y(b, dark, 0.13, 0.09, 0.5, 0.65, s * 0.34, 0.1, 8)
        cyl_y(b, None, 0.05, 0.05, 0.65, 0.7, s * 0.34, 0.1, 6, glow=True)
    for y in (-0.15, 0.3):
        bar(b, dark, (-0.34, y, 0.1), (0.34, y, 0.1), 0.06)
    bar(b, dark, (-0.34, -0.15, 0.1), (0.34, 0.3, 0.1), 0.04)
    bar(b, dark, (0.34, -0.15, 0.1), (-0.34, 0.3, 0.1), 0.04)
    bx(b, hull, 0, 0.07, 0.2, 0.24, 0.36, 0.2)                      # small cabin
    gbx(b, 0, -0.12, 0.22, 0.16, 0.03, 0.08)
    bar(b, acc, (0.0, -0.1, 0.12), (0.0, -0.75, 0.3), 0.05)        # manipulator arm
    bx(b, acc, 0, -0.8, 0.3, 0.12, 0.08, 0.12, math.pi / 4)
    bx(b, dark, 0, 0.45, 0.35, 0.5, 0.04, 0.04)                     # gantry frame at the stern
    for s in (-1, 1):
        bar(b, dark, (s * 0.25, 0.45, 0.1), (s * 0.25, 0.45, 0.5), 0.04)
    gbx(b, 0, 0.45, 0.5, 0.1, 0.05, 0.05)


def build_gemini(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    mid = 0x7a78f0
    for s in (-1, 1):                                               # twin spindle hulls, blue to violet
        x = s * 0.4
        sections = [(-1.1, x, 0.02, 0.1), (-0.6, x, 0.13, 0.1), (0.0, x, 0.16, 0.1), (0.6, x, 0.14, 0.1), (1.0, x, 0.08, 0.1)]
        # loft is centred on x = 0, so shift by building then translating
        before = set(b.hull.verts)
        loft(b, [(y, hw, hw, cz) for (y, _x, hw, cz) in sections], [hull, mid, acc, acc], 8, 2.0)
        for v in set(b.hull.verts) - before:
            v.co.x += x
        cyl_y(b, None, 0.06, 0.06, 1.0, 1.06, x, 0.1, 6, glow=True)
    for y in (-0.3, 0.45):
        bar(b, trim, (-0.4, y, 0.1), (0.4, y, 0.1), 0.07)
    bx(b, trim, 0, 0.05, 0.12, 0.3, 0.7, 0.2)                       # central bridge
    gbx(b, 0, -0.32, 0.16, 0.22, 0.03, 0.08)
    for s in (-1, 1):                                               # two sensor dishes on masts
        bar(b, dark, (s * 0.4, 0.1, 0.2), (s * 0.55, 0.1, 0.75), 0.05)
        b.add(lambda bm, s=s: bmesh.ops.create_cone(bm, cap_ends=False, segments=b.seg(12), radius1=0.34, radius2=0.04, depth=0.12, matrix=Matrix.Translation((s * 0.55, 0.1, 0.82)) @ Matrix.Rotation(s * 0.5, 4, "Y")), trim)
        sph(b, acc, 0.05, s * 0.55, 0.1, 0.9, 6, glow=True)
    bar(b, acc, (0, -0.1, 0.2), (0, -1.5, 0.2), 0.04)               # forward sensor boom
    sph(b, acc, 0.07, 0, -1.5, 0.2, 6)


def build_grok(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    loft(b, [(-1.4, 0.02, 0.02, 0.1), (-1.0, 0.1, 0.1, 0.1), (0.0, 0.16, 0.15, 0.1), (0.7, 0.14, 0.14, 0.1), (1.0, 0.1, 0.1, 0.1)], [hull, hull, hull, dark], 8, 2.0)
    for y in (-0.6, 0.1, 0.55):
        cyl_y(b, acc, 0.19, 0.19, y, y + 0.06, 0, 0.1, 8)
    for s in (-1, 1):                                               # short swept fins
        panel(b, trim, [(0.12, -0.1), (0.7, 0.4), (0.7, 0.55), (0.14, 0.5)], (0, 0, 0.1), (s, 0, 0), (0, 1, 0), 0.04)
    masts = [(-0.18, -0.45, 1.3), (0.18, -0.1, 1.55), (-0.22, 0.35, 1.2), (0.2, 0.6, 1.45)]
    for x, y, h in masts:                                           # four antenna masts with cross bars
        bar(b, acc, (x * 0.6, y, 0.2), (x, y, h), 0.035)
        for k, w in ((0.55, 0.22), (0.8, 0.15)):
            bx(b, trim, x, y, 0.2 + (h - 0.2) * k, w, 0.025, 0.025)
        sph(b, None, 0.04, x, y, h + 0.03, 6, glow=True)
    bar(b, dark, (0, 0.9, 0.1), (0, 1.35, 0.35), 0.05)            # rear boom with a flat dish
    b.add(lambda bm: bmesh.ops.create_cone(bm, cap_ends=False, segments=b.seg(14), radius1=0.5, radius2=0.05, depth=0.16, matrix=Matrix.Translation((0, 1.4, 0.4)) @ Matrix.Rotation(math.pi / 2 + 0.2, 4, "X")), trim)
    cyl_y(b, None, 0.07, 0.07, 1.0, 1.05, 0, 0.1, 6, glow=True)


def build_qwen(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    bx(b, dark, 0, 0.1, 0.1, 0.26, 2.0, 0.22)                       # truss spine
    bx(b, hull, 0, -0.95, 0.15, 0.45, 0.4, 0.34)                    # cockpit
    gbx(b, 0, -1.16, 0.2, 0.32, 0.03, 0.1)
    cyl_y(b, dark, 0.16, 0.28, 1.0, 1.25, 0, 0.1, 8)
    cyl_y(b, None, 0.2, 0.2, 1.25, 1.3, 0, 0.1, 8, glow=True)
    for s in (-1, 1):
        for k, y in enumerate((-0.45, 0.15, 0.75)):                 # cargo racks, each an open frame with a lit compute block
            x = s * 0.5
            if b.lod:
                bx(b, hull, x, y, 0.12, 0.46, 0.5, 0.42)
            else:
                for dx in (-0.23, 0.23):
                    for dz in (-0.21, 0.21):
                        bx(b, hull, x + dx, y, 0.12 + dz, 0.04, 0.5, 0.04)
                for dy in (-0.25, 0.25):
                    for dz in (-0.21, 0.21):
                        bx(b, trim, x, y + dy, 0.12 + dz, 0.46, 0.04, 0.04)
                    for dx in (-0.23, 0.23):
                        bx(b, hull, x + dx, y + dy, 0.12, 0.04, 0.04, 0.42)
            gbx(b, x, y, 0.12, 0.3, 0.3, 0.26)
            bar(b, dark, (s * 0.13, y, 0.1), (x - s * 0.23, y, 0.12), 0.05)
    bx(b, acc, 0, 0.1, 0.24, 0.1, 1.8, 0.03)                        # lit seam


def build_meta(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    for y, col in ((-0.5, hull), (0.5, acc)):                       # two linked rings, an infinity in plan
        b.add(lambda bm, y=y: torus(bm, 0.5, 0.075, 0, y, 0.1, b.seg(28), b.seg(8), "XY"), col)
    sph(b, trim, 0.3, 0, 0, 0.1, 12, sy=1.3)                        # research pod
    sph(b, None, 0.14, 0, -0.34, 0.14, 8, glow=True)                # lens
    for s in (-1, 1):
        bar(b, dark, (s * 0.2, 0, 0.1), (s * 0.5, -0.5, 0.1), 0.05)
        bar(b, dark, (s * 0.2, 0, 0.1), (s * 0.5, 0.5, 0.1), 0.05)
    cyl_y(b, acc, 0.08, 0.1, 0.25, 0.8, 0, 0.1, 8)
    cyl_y(b, None, 0.07, 0.07, 0.8, 0.85, 0, 0.1, 6, glow=True)
    bar(b, hull, (0, 0, 0.35), (0, -0.2, 0.7), 0.04)
    sph(b, acc, 0.06, 0, -0.2, 0.72, 6)


def build_sys(b, S):
    hull, trim, acc, dark = S["hull"], S["trim"], S["accent"], S["dark"]
    loft(b, [(-1.0, 0.05, 0.05, 0.1), (-0.5, 0.3, 0.12, 0.1), (0.2, 0.52, 0.17, 0.12), (0.8, 0.46, 0.15, 0.12)], [hull, hull, hull], 8, 3.0)
    for s in (-1, 1):
        bx(b, trim, s * 0.42, 0.15, 0.2, 0.06, 0.8, 0.08)           # silver armour stripes
        bx(b, dark, s * 0.6, 0.35, 0.1, 0.16, 0.7, 0.14)            # sponsons
        bar(b, trim, (s * 0.2, -0.5, 0.18), (s * 0.2, -1.25, 0.18), 0.045)      # twin barrels
        cyl_y(b, dark, 0.12, 0.15, 0.8, 1.0, s * 0.28, 0.12, 8)
        cyl_y(b, None, 0.08, 0.08, 1.0, 1.05, s * 0.28, 0.12, 6, glow=True)
        sph(b, None, 0.04, s * 0.62, 0.7, 0.1, 6, glow=True)
    cyl_z(b, trim, 0.2, 0.12, 0.12, 0, 0.1, 0.28, 10)               # radar base and dome
    b.add(lambda bm: bmesh.ops.create_uvsphere(bm, u_segments=b.seg(14), v_segments=b.seg(14) // 2, radius=0.3, matrix=Matrix.Translation((0, 0.1, 0.4))), trim)
    bmesh.ops.delete(b.hull, geom=[v for v in b.hull.verts if v.co.z < 0.4 - 1e-4 and abs(v.co.y - 0.1) < 0.31 and math.hypot(v.co.x, v.co.y - 0.1) < 0.31 and v.co.z > 0.39], context="VERTS")
    torus(b.glow, 0.3, 0.02, 0, 0.1, 0.42, b.seg(24), 4, "XY")
    bar(b, dark, (0, 0.1, 0.7), (0, 0.1, 0.95), 0.03)
    sph(b, None, 0.045, 0, 0.1, 0.97, 6, glow=True)


BUILDERS = {"ozo": build_ozo, "claude": build_claude, "chatgpt": build_chatgpt, "codex": build_codex, "gemini": build_gemini, "grok": build_grok, "qwen": build_qwen, "meta": build_meta, "sys": build_sys}


def tri_count(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def make_ship(name, lod):
    S = SHIPS[name]
    b = Builder(name, lod)
    BUILDERS[name](b, S)
    bmesh.ops.recalc_face_normals(b.hull, faces=b.hull.faces)
    bmesh.ops.recalc_face_normals(b.glow, faces=b.glow.faces)
    tag = f"LOD{lod}"
    hull = new_object(f"Hull_{tag}", b.hull)
    hull.data.materials.append(material(f"{name}_hull", S["hull"], "metal", vertex_colour=True))
    glow = new_object(f"Glow_{tag}", b.glow)
    glow.data.materials.append(material(f"{name}_glow", S["glow"], "emissive_window", emission_hex=S["glow"]))
    return hull, glow


def render_view(path, objects, az, el, size, dist=4.6):
    scene = bpy.context.scene
    for o in list(bpy.data.objects):
        if o.type in ("CAMERA", "LIGHT"):
            bpy.data.objects.remove(o)
    setup_rig()
    cam_data = bpy.data.cameras.new("cam")
    cam_data.lens = 50
    cam = bpy.data.objects.new("cam", cam_data)
    bpy.context.collection.objects.link(cam)
    a, e = math.radians(az), math.radians(el)
    target = Vector((0, 0.1, 0.15))
    cam.location = target + Vector((dist * math.cos(e) * math.sin(a), -dist * math.cos(e) * math.cos(a), dist * math.sin(e)))
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 16
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG" if path.endswith(".png") else "WEBP"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def parse():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out, render, only = "art/universe/export", None, []
    i = 0
    while i < len(argv):
        if argv[i] == "--out":
            out = argv[i + 1]; i += 2
        elif argv[i] == "--render":
            render = argv[i + 1]; i += 2
        elif argv[i] == "--only":
            only = argv[i + 1:]; break
        else:
            i += 1
    return out, render, only


def export(objects, path):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_apply=True, export_yup=True, export_draco_mesh_compression_enable=False)


def main():
    out, render, only = parse()
    os.makedirs(out, exist_ok=True)
    names = [n for n in SHIPS if not only or n in only]
    report = []
    tmp = os.path.join(os.path.abspath(render), "_tmp") if render else None
    if tmp:
        os.makedirs(tmp, exist_ok=True)
    for name in names:
        clear_scene()
        h0, g0 = make_ship(name, 0)
        h1, g1 = make_ship(name, 1)
        t0, t1 = tri_count(h0) + tri_count(g0), tri_count(h1) + tri_count(g1)
        report.append((name, t0, t1))
        print(f"SHIP {name} LOD0 {t0} tris, LOD1 {t1} tris")
        assert t0 < SHIP_TRIS["LOD0"], f"{name} LOD0 {t0} over budget"
        assert t1 < SHIP_TRIS["LOD1"], f"{name} LOD1 {t1} over budget"
        if render:
            for o in (h1, g1):
                o.hide_render = True
            rd = os.path.abspath(render)
            render_view(os.path.join(rd, f"ship_{name}.webp"), [h0, g0], 35, 22, 512)
            render_view(os.path.join(tmp, f"{name}_a.png"), [h0, g0], 35, 22, 256)
            render_view(os.path.join(tmp, f"{name}_top.png"), [h0, g0], 180, 88, 256, 4.2)
            for o in (h0, g0):
                o.hide_render = True
            for o in (h1, g1):
                o.hide_render = False
            render_view(os.path.join(tmp, f"{name}_lod1.png"), [h1, g1], 35, 22, 256)
            for o in (h0, g0, h1, g1):
                o.hide_render = False
            bpy.ops.wm.save_as_mainfile(filepath=os.path.join(rd, f"ship_{name}.blend"))
        export([h0, g0, h1, g1], os.path.join(out, f"ship_{name}.glb"))
        print(f"exported ship_{name}.glb")
    if render and not only:
        contact_sheet(os.path.abspath(render), tmp, names)
    print("TRIS", report)


def contact_sheet(rd, tmp, names):
    import numpy as np
    size = 256
    rows = ["a", "top", "lod1"]
    W, H = size * len(names), size * len(rows)
    sheet = np.zeros((H, W, 4), dtype=np.float32)
    sheet[..., :3] = (0.02, 0.03, 0.06)
    sheet[..., 3] = 1.0
    for r, tag in enumerate(rows):
        for c, name in enumerate(names):
            img = bpy.data.images.load(os.path.join(tmp, f"{name}_{tag}.png"))
            px = np.empty(size * size * 4, dtype=np.float32)
            img.pixels.foreach_get(px)
            px = px.reshape(size, size, 4)
            a = px[..., 3:4]
            y0 = H - (r + 1) * size            # image rows are bottom-up
            tile = sheet[y0:y0 + size, c * size:(c + 1) * size, :3]
            sheet[y0:y0 + size, c * size:(c + 1) * size, :3] = tile * (1 - a) + px[..., :3] * a
            bpy.data.images.remove(img)
    out = bpy.data.images.new("sheet", W, H, alpha=True)
    out.pixels.foreach_set(sheet.ravel())
    out.filepath_raw = os.path.join(rd, "ships_contact_sheet.webp")
    out.file_format = "WEBP"
    out.save()
    print("contact sheet written")


main()
