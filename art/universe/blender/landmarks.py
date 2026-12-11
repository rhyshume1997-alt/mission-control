"""Recognisable landmarks for each world, built from bmesh primitives in local space (z is up, base at z = 0).

Every builder takes (body, glow, s): two bmesh objects (painted metal or stone, and emissive windows or seams) and the
size unit s. Toy-miniature scale: a building is a few percent of the planet's radius. Ran under Blender 5.3.1.
"""
import math

import bmesh
from mathutils import Matrix, Vector


def T(x=0.0, y=0.0, z=0.0):
    return Matrix.Translation((x, y, z))


def box(bm, sx, sy, sz, x=0.0, y=0.0, z=0.0, rot=0.0):
    bmesh.ops.create_cube(bm, size=1.0, matrix=T(x, y, z + sz / 2) @ Matrix.Rotation(rot, 4, "Z") @ Matrix.Diagonal((sx, sy, sz, 1.0)))


def cyl(bm, r1, r2, h, x=0.0, y=0.0, z=0.0, seg=10, cap=True):
    bmesh.ops.create_cone(bm, cap_ends=cap, cap_tris=False, segments=seg, radius1=r1, radius2=r2, depth=h, matrix=T(x, y, z + h / 2))


def dome(bm, r, x=0.0, y=0.0, z=0.0, seg=14):
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2, radius=r, matrix=T(x, y, z))
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v.co.z < z - 1e-4], context="VERTS")


def ball(bm, r, x=0.0, y=0.0, z=0.0, seg=12):
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2, radius=r, matrix=T(x, y, z))


def beam(bm, a, b, thick):
    """A square bar from point a to point b."""
    a, b = Vector(a), Vector(b)
    d = b - a
    length = d.length
    if length < 1e-6:
        return
    rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
    bmesh.ops.create_cube(bm, size=1.0, matrix=T(*((a + b) / 2)) @ rot @ Matrix.Diagonal((thick, thick, length, 1.0)))


def torus(bm, R, r, x=0.0, y=0.0, z=0.0, major=28, minor=8, plane="XZ"):
    """A ring of radius R with tube radius r, standing in the XZ plane (upright) or lying in XY."""
    rings = []
    for i in range(major):
        a = math.tau * i / major
        ring = []
        for j in range(minor):
            b = math.tau * j / minor
            rad = R + r * math.cos(b)
            if plane == "XZ":
                p = (x + rad * math.cos(a), y + r * math.sin(b), z + rad * math.sin(a))
            else:
                p = (x + rad * math.cos(a), y + rad * math.sin(a), z + r * math.sin(b))
            ring.append(bm.verts.new(p))
        rings.append(ring)
    for i in range(major):
        n = (i + 1) % major
        for j in range(minor):
            m = (j + 1) % minor
            bm.faces.new((rings[i][j], rings[n][j], rings[n][m], rings[i][m]))


def dish(bm, r, x, y, z, tilt=0.5, seg=12):
    """A shallow radar dish on a stem, tilted toward the sky."""
    cyl(bm, r * 0.08, r * 0.1, r * 0.7, x, y, z, 6)
    m = T(x, y, z + r * 0.78) @ Matrix.Rotation(tilt, 4, "X")
    bmesh.ops.create_cone(bm, cap_ends=False, segments=seg, radius1=r, radius2=r * 0.12, depth=r * 0.32, matrix=m)


def hexprism(bm, r, h, x=0.0, y=0.0, z=0.0):
    cyl(bm, r, r, h, x, y, z, 6)


# ---------- named landmarks ----------
def workshop_dome(body, glow, s):
    box(body, s * 1.3, s * 1.0, s * 0.5)
    dome(body, s * 0.62, 0, 0, s * 0.5, 14)
    box(glow, s * 0.28, s * 0.05, s * 0.34, 0, -s * 0.52, 0.02)  # lit door
    cyl(body, s * 0.07, s * 0.07, s * 0.5, s * 0.45, s * 0.3, s * 0.5, 6)  # chimney


def crane(body, glow, s):
    cyl(body, s * 0.22, s * 0.3, s * 0.2)
    box(body, s * 0.14, s * 0.14, s * 2.2, 0, 0, s * 0.2)
    beam(body, (-s * 0.9, 0, s * 2.4), (s * 1.3, 0, s * 2.4), s * 0.12)
    beam(body, (0, 0, s * 2.4), (s * 0.5, 0, s * 2.9), s * 0.07)
    beam(body, (s * 1.0, 0, s * 2.4), (s * 1.0, 0, s * 1.5), s * 0.03)
    box(glow, s * 0.1, s * 0.1, s * 0.1, s * 1.0, 0, s * 1.4)


def arched_hall(body, glow, s):
    box(body, s * 1.9, s * 0.9, s * 0.4)
    m = T(0, 0, s * 0.4) @ Matrix.Rotation(math.pi / 2, 4, "Y")
    bmesh.ops.create_cone(body, cap_ends=True, segments=14, radius1=s * 0.45, radius2=s * 0.45, depth=s * 1.9, matrix=m)
    for k in (-1, 0, 1):
        box(glow, s * 0.22, s * 0.04, s * 0.45, k * s * 0.6, -s * 0.46, 0.02)  # arched windows


def library_tower(body, glow, s):
    for i, (r, h) in enumerate(((0.55, 0.9), (0.46, 0.9), (0.36, 0.9), (0.24, 0.7))):
        hexprism(body, s * r, s * h, 0, 0, s * 0.9 * i)
    for i in range(3):
        cyl(glow, s * 0.5 - i * 0.1 * s, s * 0.5 - i * 0.1 * s, s * 0.05, 0, 0, s * (0.88 + 0.9 * i), 6)


def hex_lattice(body, glow, s):
    for q in range(-1, 2):
        for r in range(-1, 2):
            if abs(q + r) > 1:
                continue
            x = s * 0.62 * (q + r / 2) * 1.0
            y = s * 0.54 * r
            hexprism(body, s * 0.3, s * 0.08 + 0.05 * s * ((q * 3 + r) % 3), x, y, 0)
    for q in (-1, 1):
        hexprism(glow, s * 0.12, s * 0.2, s * 0.62 * q, 0, s * 0.1)


def forge(body, glow, s):
    box(body, s * 1.1, s * 0.8, s * 0.5)
    cyl(body, s * 0.16, s * 0.12, s * 1.3, s * 0.3, 0, s * 0.5, 8)
    cyl(body, s * 0.1, s * 0.1, s * 0.7, -s * 0.3, s * 0.2, s * 0.5, 8)
    box(glow, s * 0.5, s * 0.05, s * 0.18, 0, -s * 0.42, s * 0.12)  # furnace mouth


def gantry(body, glow, s):
    for x in (-1, 1):
        beam(body, (x * s * 0.8, 0, 0), (x * s * 0.8, 0, s * 1.8), s * 0.16)
        beam(body, (x * s * 0.8, 0, 0), (x * s * 0.45, 0, s * 1.8), s * 0.07)
    beam(body, (-s * 0.9, 0, s * 1.8), (s * 0.9, 0, s * 1.8), s * 0.18)
    box(glow, s * 0.3, s * 0.1, s * 0.1, 0, 0, s * 1.55)


def twin_spire(body, glow, s):
    for x, lean in ((-1, -0.12), (1, 0.12)):
        m = T(x * s * 0.35, 0, s * 1.2) @ Matrix.Rotation(lean, 4, "Y")
        bmesh.ops.create_cone(body, cap_ends=True, segments=6, radius1=s * 0.24, radius2=s * 0.02, depth=s * 2.4, matrix=m)
    ball(glow, s * 0.12, 0, 0, s * 1.2, 8)


def prism(body, glow, s):
    m = T(0, 0, s * 0.9) @ Matrix.Diagonal((s * 0.5, s * 0.5, s * 1.1, 1.0))
    bmesh.ops.create_icosphere(glow, subdivisions=1, radius=1.0, matrix=m)
    cyl(body, s * 0.35, s * 0.28, s * 0.18)


def mast(body, glow, s):
    cyl(body, s * 0.06, s * 0.1, s * 2.6, 0, 0, 0, 6)
    for z, w in ((1.0, 0.5), (1.7, 0.35), (2.3, 0.22)):
        box(body, s * w, s * 0.04, s * 0.04, 0, 0, s * z)
    ball(glow, s * 0.07, 0, 0, s * 2.65, 6)


def dish_array(body, glow, s):
    box(body, s * 1.2, s * 0.7, s * 0.14)
    for i, x in enumerate((-0.45, 0.0, 0.45)):
        dish(body, s * 0.34, s * x, 0, s * 0.14, 0.5 + 0.15 * i)
    ball(glow, s * 0.05, 0, -s * 0.3, s * 0.2, 6)


def compute_grid(body, glow, s):
    box(body, s * 1.6, s * 1.6, s * 0.12)
    n = 4
    for i in range(n):
        for j in range(n):
            h = s * (0.14 + 0.1 * ((i * 3 + j * 5) % 4))
            box(body, s * 0.28, s * 0.28, h, (i - (n - 1) / 2) * s * 0.38, (j - (n - 1) / 2) * s * 0.38, s * 0.12)
    for i in range(n + 1):
        off = (i - n / 2) * s * 0.38
        box(glow, s * 1.55, s * 0.03, s * 0.02, 0, off, s * 0.13)
        box(glow, s * 0.03, s * 1.55, s * 0.02, off, 0, s * 0.13)


def lens_ring(body, glow, s):
    cyl(body, s * 0.4, s * 0.5, s * 0.25)
    torus(body, s * 0.95, s * 0.12, 0, 0, s * 1.35, 30, 8, "XZ")
    ball(glow, s * 0.45, 0, 0, s * 1.35, 12)


def beacon(body, glow, s):
    cyl(body, s * 0.2, s * 0.14, s * 1.8, 0, 0, 0, 8)
    ball(glow, s * 0.2, 0, 0, s * 1.9, 8)


def dome_house(body, glow, s):
    dome(body, s * 0.55, 0, 0, 0, 12)
    box(glow, s * 0.14, s * 0.05, s * 0.18, 0, -s * 0.55, 0.02)


def block(body, glow, s):
    box(body, s * 0.8, s * 0.8, s * 0.9)
    box(glow, s * 0.5, s * 0.03, s * 0.12, 0, -s * 0.41, s * 0.5)


def pylon(body, glow, s):
    cyl(body, s * 0.1, s * 0.14, s * 1.8, 0, 0, 0, 6)
    ball(glow, s * 0.18, 0, 0, s * 1.95, 6)


def solar_field(body, glow, s):
    for i in (-1, 0, 1):
        box(body, s * 0.9, s * 0.4, s * 0.05, 0, i * s * 0.5, s * 0.25)
        box(glow, s * 0.86, s * 0.36, s * 0.01, 0, i * s * 0.5, s * 0.3)


def spire(body, glow, s):
    cyl(body, s * 0.3, s * 0.02, s * 2.4, 0, 0, 0, 6)


BUILDERS = {f.__name__: f for f in (workshop_dome, crane, arched_hall, library_tower, hex_lattice, forge, gantry, twin_spire, prism, mast, dish_array,
                                     compute_grid, lens_ring, beacon, dome_house, block, pylon, solar_field, spire)}

# What each world gets: (builder, how many, size as a fraction of planet radius). The first two or three are the signature landmarks.
RECIPES = {
    "claude": [("workshop_dome", 4, 0.14), ("crane", 3, 0.11), ("arched_hall", 3, 0.12), ("block", 6, 0.07)],
    "chatgpt": [("library_tower", 4, 0.11), ("hex_lattice", 3, 0.15), ("dome_house", 4, 0.07)],
    "codex": [("forge", 3, 0.2), ("gantry", 2, 0.2), ("pylon", 3, 0.1)],
    "gemini": [("twin_spire", 3, 0.13), ("prism", 5, 0.12), ("spire", 4, 0.1)],
    "grok": [("mast", 6, 0.12), ("dish_array", 3, 0.15), ("block", 4, 0.07)],
    "qwen": [("compute_grid", 4, 0.15), ("pylon", 6, 0.08), ("block", 4, 0.07)],
    "meta": [("lens_ring", 2, 0.14), ("dome_house", 5, 0.07), ("beacon", 3, 0.08)],
    "machine": [("compute_grid", 3, 0.14), ("block", 6, 0.08), ("pylon", 4, 0.08)],
    "cloud": [("dome_house", 5, 0.1), ("spire", 3, 0.1)],
    "network": [("mast", 5, 0.12), ("dish_array", 3, 0.14), ("pylon", 4, 0.08)],
    "energy": [("solar_field", 6, 0.14), ("pylon", 3, 0.1)],
    "home": [("dome_house", 8, 0.09), ("workshop_dome", 3, 0.11), ("block", 4, 0.06)],
    "automation": [("forge", 3, 0.14), ("gantry", 3, 0.14), ("block", 4, 0.07)],
    "media": [("dome_house", 4, 0.12), ("spire", 3, 0.11)],
    "security": [("dish_array", 3, 0.15), ("mast", 4, 0.12), ("block", 4, 0.07)],
    "knowledge": [("library_tower", 4, 0.1), ("hex_lattice", 2, 0.13)],
    "notifications": [("beacon", 5, 0.1), ("spire", 3, 0.1)],
    "business": [("block", 6, 0.09), ("dome_house", 4, 0.08), ("library_tower", 2, 0.09)],
}
