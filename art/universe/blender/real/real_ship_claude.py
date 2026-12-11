"""Claude's industrial engineering vessel (original design): a panelled terracotta and cream hull, two articulated crane arms,
a three-bell engine assembly with heat-tile shield, a cockpit with emissive windows, port (red), starboard (green) and white
strobe navigation lights, and a forward docking collar with lights. Three levels of detail in one glTF.

  blender -b --factory-startup -t 2 -P art/universe/blender/real/real_ship_claude.py -- --out art/universe/export/real --render art/universe/renders/real

Axes while building: the nose points along +Y, up is +Z, starboard is +X. A root empty turned 180 degrees about Z puts the nose
on glTF +Z (Y up) after export, like the other ships.
Budgets (asserted): LOD0 < 25,000 triangles, LOD1 < 6,000, LOD2 < 1,500.
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

from real_lib import (Builder, MaterialLibrary, clear_scene, count_tris, descendants, empty, export_glb, make_surface_textures,  # noqa: E402
                      parse_args, render_still, sun_rig, world_stars)

HULL, TRIM, ACCENT, DARK, GLOW = 0xC4693D, 0xF1E3C8, 0xF2B05E, 0x3A2A22, 0xFFA860
BUDGET = {"LOD0": 25000, "LOD1": 6000, "LOD2": 1500}

DETAIL = {
    "LOD0": dict(rings=30, cols=24, inset=0.09, greebles=110, seg=24, crane=True, sponson_panels=True, tiles=True),
    "LOD1": dict(rings=11, cols=12, inset=0.0, greebles=18, seg=12, crane=False, sponson_panels=False, tiles=True),
    "LOD2": dict(rings=4, cols=8, inset=0.0, greebles=0, seg=6, crane=False, sponson_panels=False, tiles=False),
}


def superellipse(cx, cz, w, h, cols, n=3.2, z_lift=0.0):
    pts = []
    for k in range(cols):
        a = 2 * math.pi * k / cols
        c, s = math.cos(a), math.sin(a)
        x = w * math.copysign(abs(c) ** (2 / n), c)
        z = h * math.copysign(abs(s) ** (2 / n), s)
        pts.append((cx + x, 0.0, cz + z + z_lift))
    return pts


# Key profile along the hull: (y, half width, half height, centre z). Aft engine block, mid hull, tapering forward section.
PROFILE = [(-6.2, 2.0, 1.55, 0.0), (-5.6, 2.35, 1.85, 0.0), (-3.6, 2.35, 1.85, 0.0), (-3.4, 2.05, 1.65, 0.0), (0.2, 2.1, 1.7, 0.0), (2.2, 1.95, 1.55, 0.0),
           (3.6, 1.45, 1.2, -0.1), (4.7, 1.0, 0.85, -0.2), (5.2, 0.9, 0.78, -0.2)]


def profile_at(y):
    for (y0, w0, h0, c0), (y1, w1, h1, c1) in zip(PROFILE, PROFILE[1:]):
        if y0 <= y <= y1:
            t = (y - y0) / (y1 - y0) if y1 > y0 else 0
            return w0 + (w1 - w0) * t, h0 + (h1 - h0) * t, c0 + (c1 - c0) * t
    return PROFILE[-1][1:]


def hull_sections(rings, cols):
    ys = [PROFILE[0][0] + (PROFILE[-1][0] - PROFILE[0][0]) * i / (rings - 1) for i in range(rings)]
    # make sure the knee points of the profile get a ring
    ys = sorted(set([round(y, 4) for y in ys] + [p[0] for p in PROFILE[1:-1]])) if rings > 8 else ys
    secs = []
    for y in ys:
        w, h, c = profile_at(y)
        ring = superellipse(0, c, w, h, cols)
        secs.append([(p[0], y, p[2]) for p in ring])
    return secs


def nozzle_profile(throat, bell_len, bell_r, seg_rings=7):
    """Bell nozzle outer profile as (radius, z) pairs with z running down -Y of the ship (z here is distance aft)."""
    pts = [(throat * 1.5, 0.0), (throat * 1.35, 0.25)]
    for i in range(1, seg_rings + 1):
        t = i / seg_rings
        r = throat + (bell_r - throat) * (t ** 0.62)
        pts.append((r, 0.25 + bell_len * t))
    return pts


def add_nozzle(b, mat_outer, mat_inner, mat_glow, centre, throat, bell_len, bell_r, seg):
    """A nozzle pointing aft (-Y). Built along +Z then turned to point down -Y."""
    from mathutils import Euler, Matrix
    xf = Matrix.Translation(Vector(centre)) @ Euler((math.radians(90), 0, 0)).to_matrix().to_4x4()  # +Z becomes -Y... see below
    prof = nozzle_profile(throat, bell_len, bell_r)
    # Rotating +Z by +90 degrees about X sends it to -Y... no: it sends +Z to -Y only for a -90 turn; use that.
    xf = Matrix.Translation(Vector(centre)) @ Euler((math.radians(90), 0, 0)).to_matrix().to_4x4()
    b.lathe(mat_outer, prof, seg=seg, xf=xf)
    inner = [(r * 0.9, z - 0.02) for r, z in prof[1:]]
    b.lathe(mat_inner, inner, seg=seg, xf=xf)
    # Glowing throat disc, just inside the bell.
    b.cyl(mat_glow, (centre[0], centre[1] - 0.28, centre[2]), (centre[0], centre[1] - 0.34, centre[2]), throat * 1.05, throat * 1.05, max(8, seg // 2))


def crane_parts(side, d, anim):
    """Returns three Builders (base, upper, fore) in local coordinates, or one combined Builder when static."""
    s = side  # +1 starboard, -1 port
    parts = {}

    def new(name):
        return Builder(name, MATS)

    base, upper, fore = new("crane_base"), new("crane_upper"), new("crane_fore")
    # Base turret (stays still): a drum on a plinth.
    base.cyl("Hull_Dark", (0, 0, -0.1), (0, 0, 0.35), 0.62, 0.55, d["seg"], panel=0.02 if d["inset"] else 0)
    base.cyl("Hull_Terracotta", (0, 0, 0.35), (0, 0, 0.72), 0.5, 0.46, d["seg"])
    base.cyl("Hull_Cream", (0, 0, 0.72), (0, 0, 0.8), 0.52, 0.52, d["seg"])
    for k in range(3 if d["inset"] else 0):
        a = k * 2 * math.pi / 3
        base.box("Hull_Dark", (0.6 * math.cos(a), 0.6 * math.sin(a), 0.1), (0.14, 0.14, 0.34), bevel=0.01)
    # Upper arm: a box beam with a lattice of ribs on the sides, running forward along +Y from the shoulder joint.
    upper.cyl("Brushed_Steel", (-0.34, 0, 0), (0.34, 0, 0), 0.3, 0.3, d["seg"])  # shoulder pin
    upper.box("Hull_Terracotta", (0, 1.9, 0.05), (0.5, 3.4, 0.55), panel=0.025 if d["inset"] else 0, bevel=0.025 if d["inset"] else 0)
    upper.box("Hull_Cream", (0, 1.9, 0.38), (0.34, 3.0, 0.12))
    if d["inset"]:
        for i in range(8):
            y = 0.5 + i * 0.4
            upper.box("Hull_Dark", (0.29, y, 0.05), (0.06, 0.07, 0.5))
            upper.box("Hull_Dark", (-0.29, y, 0.05), (0.06, 0.07, 0.5))
        upper.cyl("Brushed_Steel", (0.18, 0.3, -0.28), (0.18, 3.4, -0.28), 0.045, 0.045, 8)  # hydraulic ram
        upper.cyl("Brushed_Steel", (-0.18, 0.3, -0.28), (-0.18, 3.4, -0.28), 0.045, 0.045, 8)
    upper.cyl("Brushed_Steel", (-0.36, 3.7, 0), (0.36, 3.7, 0), 0.33, 0.33, d["seg"])  # elbow
    # Forearm and gripper, from the elbow (origin of its local frame).
    fore.box("Hull_Terracotta", (0, 1.6, 0), (0.42, 2.8, 0.42), panel=0.025 if d["inset"] else 0, bevel=0.02 if d["inset"] else 0)
    fore.box("Hull_Amber", (0, 1.0, 0.22), (0.3, 0.7, 0.06))
    fore.box("Hull_Amber", (0, 2.2, 0.22), (0.3, 0.7, 0.06))
    fore.cyl("Brushed_Steel", (0, 3.0, 0), (0, 3.35, 0), 0.26, 0.26, d["seg"])  # wrist
    for k in range(3 if d["inset"] or d["seg"] >= 12 else 2):
        a = k * 2 * math.pi / 3 + math.pi / 2
        x, z = 0.2 * math.cos(a), 0.2 * math.sin(a)
        fore.box("Hull_Dark", (x, 3.7, z), (0.1, 0.7, 0.1), rot=(0, 0, 0), bevel=0.01 if d["inset"] else 0)
        fore.box("Brushed_Steel", (x * 1.3, 4.1, z * 1.3), (0.08, 0.22, 0.14))
    fore.box("Work_Lights", (0, 3.05, 0.3), (0.1, 0.05, 0.06))
    return base, upper, fore


MATS = {}


def build_lod(lod, root, textures_ready):
    d = DETAIL[lod]
    holder = empty(lod, parent=root)
    rng = random.Random(40)
    tris = 0
    main = Builder(f"Ship_{lod}", MATS)
    # ---- Hull -------------------------------------------------------------------------------------------------
    secs = hull_sections(d["rings"], d["cols"])
    main.loft("Hull_Terracotta", secs, panel=d["inset"])
    # Cream bands and dark seams are separate shells slightly proud of the hull.
    for y0, y1 in ((-4.6, -4.2), (-1.2, -0.7), (1.4, 1.8)):
        ring = []
        for y in (y0, y1):
            w, h, c = profile_at(y)
            ring.append([(p[0], y, p[2]) for p in superellipse(0, c, w + 0.03, h + 0.03, d["cols"])])
        main.loft("Hull_Cream", ring, cap_start=False, cap_end=False)
    # ---- Sponsons (cargo pods) on both sides, with nav light housings at their forward tips ------------------------
    for s in (-1, 1):
        main.box("Hull_Cream", (s * 2.95, -0.8, -0.35), (1.1, 5.2, 1.35), panel=d["inset"] * 0.8 if d["sponson_panels"] else 0, bevel=0.05 if d["sponson_panels"] else 0)
        main.box("Hull_Terracotta", (s * 3.0, -0.8, 0.4), (0.9, 4.6, 0.12))
        main.box("Hull_Dark", (s * 2.5, -0.8, -0.35), (0.3, 4.6, 0.7))
        main.box("Hull_Amber", (s * 3.0, 1.6, -0.35), (0.95, 0.4, 1.2))
        # pod nose cone
        main.cyl("Hull_Terracotta", (s * 2.95, 1.8, -0.35), (s * 2.95, 2.6, -0.35), 0.52, 0.18, max(6, d["seg"] // 2))
    # ---- Engine assembly -----------------------------------------------------------------------------------------
    main.box("Hull_Dark", (0, -6.3, 0), (3.8, 0.35, 3.2), panel=d["inset"] * 0.6, bevel=0.05 if d["inset"] else 0)
    main.box("Heat_Tiles", (0, -6.52, 0), (3.5, 0.15, 3.0), panel=0)
    seg = d["seg"]
    add_nozzle(main, "Engine_Housing", "Engine_Housing", "Engine_Glow", (0, -6.6, 0.55), 0.38, 1.35, 0.78, seg)
    add_nozzle(main, "Engine_Housing", "Engine_Housing", "Engine_Glow", (-0.95, -6.6, -0.5), 0.38, 1.35, 0.78, seg)
    add_nozzle(main, "Engine_Housing", "Engine_Housing", "Engine_Glow", (0.95, -6.6, -0.5), 0.38, 1.35, 0.78, seg)
    if lod != "LOD2":
        for sx, sz in ((-1.55, 1.15), (1.55, 1.15), (-1.55, -1.2), (1.55, -1.2)):
            add_nozzle(main, "Hull_Dark", "Hull_Dark", "Engine_Glow", (sx, -6.55, sz), 0.1, 0.3, 0.2, max(6, seg // 2))
        for k in range(6 if lod == "LOD0" else 2):
            a = k * math.pi / 3
            main.cyl("Brushed_Steel", (0.0 + 0.5 * math.cos(a), -5.6, 0.55 + 0.5 * math.sin(a)), (0.0 + 0.5 * math.cos(a), -6.4, 0.55 + 0.5 * math.sin(a)), 0.05, 0.05, 6)
    # ---- Cockpit: a canopy on the forward upper hull, emissive windows under glass ---------------------------------
    w, h, c = profile_at(3.4)
    canopy = [superellipse(0, c + h * 0.9, 0.72, 0.55, max(8, d["cols"] // 2), n=2.4, z_lift=0), superellipse(0, c + h * 1.05, 0.62, 0.5, max(8, d["cols"] // 2), n=2.4)]
    secs_c = []
    for yy, sc in ((1.9, 0.82), (2.7, 1.0), (3.5, 0.95), (4.2, 0.55)):
        ww, hh, cc = profile_at(yy)
        ring = superellipse(0, cc + hh * 0.98, 0.9 * sc, 0.62 * sc, max(8, d["cols"] // 2 if d["cols"] > 8 else 8), n=2.4)
        secs_c.append([(p[0], yy, p[2]) for p in ring])
    main.loft("Hull_Cream", secs_c, panel=0.03 if d["inset"] else 0)
    for i, (x, y, z, sx, sy) in enumerate(((-0.42, 3.55, 1.52, 0.34, 0.45), (0.0, 3.62, 1.58, 0.42, 0.5), (0.42, 3.55, 1.52, 0.34, 0.45), (-0.75, 2.8, 1.45, 0.08, 0.5), (0.75, 2.8, 1.45, 0.08, 0.5))):
        if lod == "LOD2" and i > 1:
            continue
        main.box("Window_Glow", (x, y, z), (sx, sy, 0.1), rot=(math.radians(-18), 0, 0))
    main.box("Glass_Canopy", (0, 3.6, 1.64), (1.3, 0.62, 0.05), rot=(math.radians(-18), 0, 0)) if lod != "LOD2" else None
    # ---- Forward docking collar: tube, ring, clamps and lights -------------------------------------------------------
    main.cyl("Hull_Dark", (0, 5.2, -0.2), (0, 6.0, -0.2), 0.62, 0.62, seg)
    main.torus("Brushed_Steel", (0, 6.05, -0.2), 0.7, 0.09, major_seg=max(10, seg), minor_seg=6 if lod != "LOD2" else 4, rot=(math.radians(90), 0, 0))
    for k in range(6 if lod != "LOD2" else 3):
        a = k * 2 * math.pi / (6 if lod != "LOD2" else 3)
        main.box("Dock_Lights", (0.78 * math.cos(a), 6.12, -0.2 + 0.78 * math.sin(a)), (0.1, 0.06, 0.1))
        if lod == "LOD0":
            main.box("Hull_Dark", (0.55 * math.cos(a), 5.85, -0.2 + 0.55 * math.sin(a)), (0.14, 0.4, 0.14), bevel=0.01)
    # ---- Navigation lights and strobe ------------------------------------------------------------------------------
    main.sphere("Nav_Green", (3.5, 2.55, -0.35), 0.12, 8, 6)
    main.sphere("Nav_Red", (-3.5, 2.55, -0.35), 0.12, 8, 6)
    main.box("Hull_Dark", (3.45, 2.2, -0.35), (0.3, 0.3, 0.3)) if lod != "LOD2" else None
    main.box("Hull_Dark", (-3.45, 2.2, -0.35), (0.3, 0.3, 0.3)) if lod != "LOD2" else None
    main.box("Hull_Terracotta", (0, -3.9, 2.4), (0.18, 1.6, 1.2), panel=0.02 if d["inset"] else 0)  # dorsal fin
    main.sphere("Nav_Strobe", (0, -3.9, 3.1), 0.14, 8, 6)
    # ---- Greebles: vents, antennas, floodlights, cargo clamps -----------------------------------------------------------
    for i in range(d["greebles"]):
        y = rng.uniform(-5.0, 3.0)
        w, h, c = profile_at(y)
        side = rng.choice([0, 0, 1, 2, 3])
        sx, sy, sz = rng.uniform(0.1, 0.45), rng.uniform(0.12, 0.5), rng.uniform(0.04, 0.16)
        mat = rng.choice(["Hull_Dark", "Hull_Dark", "Hull_Cream", "Brushed_Steel", "Hull_Amber"])
        if side == 0:  # top
            x = rng.uniform(-w * 0.8, w * 0.8)
            if abs(x) < 0.85 and 1.6 < y < 4.3:
                continue
            main.box(mat, (x, y, c + h + sz / 2 - 0.02), (sx, sy, sz), bevel=0.01)
        elif side == 1:  # bottom
            main.box(mat, (rng.uniform(-w * 0.8, w * 0.8), y, c - h - sz / 2 + 0.02), (sx, sy, sz))
        else:  # flanks
            s = 1 if side == 2 else -1
            if abs(y + 0.8) < 2.6:
                continue  # under the sponsons
            main.box(mat, (s * (w + sz / 2 - 0.02), y, c + rng.uniform(-h * 0.6, h * 0.6)), (sz, sy, sx), bevel=0.01)
    if lod == "LOD0":
        for k in range(5):
            main.cyl("Brushed_Steel", (rng.uniform(-1.2, 1.2), rng.uniform(-5, -2), 1.85), (rng.uniform(-1.2, 1.2), rng.uniform(-5, -2), 3.0 + rng.uniform(0, 0.8)), 0.025, 0.015, 5)
        for i in range(4):
            main.box("Hull_Amber" if i % 2 else "Hull_Terracotta", (rng.choice([-1.2, 1.2]), -2.2 + i * 0.0 - (i // 2) * 1.35, 1.95 + 0.5), (0.9, 1.1, 0.9), panel=0.03, bevel=0.02)
        for x in (-1.3, 1.3):
            for y in (2.2, -3.2):
                main.box("Work_Lights", (x, y, 1.62), (0.14, 0.1, 0.07))
    objs, t = main.build(parent=holder, uv_scale=0.33)
    tris += t
    pivots = []
    # ---- Cranes --------------------------------------------------------------------------------------------------------
    for s in (-1, 1):
        mount = (s * 1.35, 0.9, 1.65)
        pivot_root = empty(f"Crane_{'P' if s < 0 else 'S'}", parent=holder, loc=mount)
        base, upper, fore = crane_parts(s, d, d["crane"])
        if d["crane"]:
            o, t1 = base.build(parent=pivot_root, uv_scale=1.0); tris += t1
            shoulder = empty(f"Crane_{'P' if s < 0 else 'S'}_Shoulder", parent=pivot_root, loc=(0, 0, 0.85), rot=(math.radians(14), 0, 0))
            o, t2 = upper.build(parent=shoulder, uv_scale=1.0); tris += t2
            elbow = empty(f"Crane_{'P' if s < 0 else 'S'}_Elbow", parent=shoulder, loc=(0, 3.7, 0), rot=(math.radians(-22), 0, 0))
            o, t3 = fore.build(parent=elbow, uv_scale=1.0); tris += t3
            pivots.append((s, shoulder, elbow))
        elif lod == "LOD1":
            # A single simplified static arm, merged geometry placed at the mount.
            for b2, off in ((base, (0, 0, 0)), (upper, (0, 0, 0.85)), (fore, (0, 3.7, 0.85))):
                pass
            sb = Builder("crane_static", MATS)
            sb.cyl("Hull_Terracotta", (0, 0, 0), (0, 0, 0.8), 0.55, 0.5, 8)
            sb.box("Hull_Terracotta", (0, 1.9, 0.9), (0.5, 3.4, 0.5))
            sb.box("Hull_Terracotta", (0, 5.0, 1.5), (0.4, 2.8, 0.4), rot=(math.radians(-18), 0, 0))
            sb.box("Hull_Dark", (0, 6.45, 2.0), (0.4, 0.8, 0.3))
            o, t1 = sb.build(parent=pivot_root, uv_scale=1.0); tris += t1
            base.bms, upper.bms, fore.bms = {}, {}, {}
        else:
            sb = Builder("crane_static", MATS)
            sb.box("Hull_Terracotta", (0, 1.9, 0.5), (0.5, 3.4, 0.5))
            sb.box("Hull_Terracotta", (0, 5.0, 1.1), (0.4, 2.8, 0.4), rot=(math.radians(-18), 0, 0))
            o, t1 = sb.build(parent=pivot_root, uv_scale=1.0); tris += t1
            base.bms, upper.bms, fore.bms = {}, {}, {}
    return holder, tris, pivots


def animate(pivots):
    """A 5 second loop (24 fps) of both crane arms working slowly, out of phase with each other. Clip name: CraneIdle."""
    scene = bpy.context.scene
    scene.render.fps = 24
    scene.frame_start, scene.frame_end = 1, 121
    for s, shoulder, elbow in pivots:
        phase = 0 if s > 0 else 30
        for obj, axis, key in ((shoulder, 0, [(0, 14), (30, 4), (60, -6), (90, 8), (120, 14)]), (elbow, 0, [(0, -22), (30, -40), (60, -14), (90, -30), (120, -22)]), (shoulder, 2, [(0, 0), (30, 7), (60, 0), (90, -7), (120, 0)])):
            for f, deg in key:
                ff = 1 + (f + phase) % 120
                obj.rotation_euler[axis] = math.radians(deg)
                obj.keyframe_insert("rotation_euler", index=axis, frame=ff)
        # make sure the last frame closes the loop exactly
        for obj, axis, v in ((shoulder, 0, 14), (elbow, 0, -22), (shoulder, 2, 0)):
            pass
    for ob in [p[1] for p in pivots] + [p[2] for p in pivots]:
        if ob.animation_data and ob.animation_data.action:
            ob.animation_data.action.name = f"CraneIdle_{ob.name}"
    bpy.context.scene.frame_set(1)


def main():
    opts = parse_args()
    clear_scene()
    tex = make_surface_textures(os.path.join(opts["out"], "tex"), "claude_ship", size=1024, seed=5)
    lib = MaterialLibrary(tex)
    MATS.update({
        "Hull_Terracotta": lib.painted_metal("Hull_Terracotta", HULL, metallic=0.0, clearcoat=0.0, roughness_scale=1.15),
        "Hull_Cream": lib.painted_metal("Hull_Cream", TRIM, metallic=0.0, clearcoat=0.0, roughness_scale=1.1),
        "Hull_Amber": lib.painted_metal("Hull_Amber", ACCENT, metallic=0.0, clearcoat=0.0, roughness_scale=1.1),
        "Hull_Dark": lib.alloy("Hull_Dark", 0x74777c),
        "Engine_Housing": lib.painted_metal("Engine_Housing", 0x1d1816, metallic=0.55, clearcoat=0.0, roughness_scale=1.45),
        "Brushed_Steel": lib.brushed_metal("Brushed_Steel", 0x8f9296, roughness_scale=1.5),
        "Heat_Tiles": lib.ceramic_tiles("Heat_Tiles", 0x1c1816),
        "Glass_Canopy": lib.glass("Glass_Canopy", 0x03060c, 0.9),
        "Window_Glow": lib.emissive("Window_Glow", 0xFFD9A0, 1.0, 0x0a0806),
        "Nav_Red": lib.emissive("Nav_Red", 0xFF1A1A, 1.0, 0x300000),
        "Nav_Green": lib.emissive("Nav_Green", 0x20FF50, 1.0, 0x003010),
        "Nav_Strobe": lib.emissive("Nav_Strobe", 0xFFFFFF, 1.0, 0x303030),
        "Engine_Glow": lib.emissive("Engine_Glow", 0x7FB8FF, 1.0, 0x101828),
        "Dock_Lights": lib.emissive("Dock_Lights", 0xFFB35A, 1.0, 0x301800),
        "Work_Lights": lib.emissive("Work_Lights", 0xFFF2D0, 1.0, 0x303028),
    })
    root = empty("Ship_Claude", rot=(0, 0, math.radians(180)))
    counts, pivots0 = {}, []
    for lod in ("LOD0", "LOD1", "LOD2"):
        holder, tris, pivots = build_lod(lod, root, tex)
        counts[lod] = tris
        if lod == "LOD0":
            pivots0 = pivots
        assert tris < BUDGET[lod], f"{lod} has {tris} triangles; budget {BUDGET[lod]}"
        print(f"  {lod}: {tris} triangles")
    animate(pivots0)
    glb = os.path.join(opts["out"], "ship_claude.glb")
    objs = [root] + descendants(root)
    from real_lib import export_glb as _exp
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", use_selection=True, export_apply=True, export_yup=True,
                              export_animations=True, export_animation_mode="SCENE", export_force_sampling=True, export_frame_range=True,
                              export_draco_mesh_compression_enable=False)
    print(f"  glb {os.path.getsize(glb) / 1024:.0f} KB {counts}")
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(opts["out"], "ship_claude.blend"), compress=True)
    if opts["render"]:
        for o in objs:
            if o.name in ("LOD1", "LOD2"):
                for c in descendants(o) + [o]:
                    c.hide_render = True
                    c.hide_viewport = True
        print("hidden for render:", sorted(o.name for o in bpy.data.objects if o.hide_render)[:6], sum(1 for o in bpy.data.objects if o.hide_render))
        world_stars(ambient=0.012)
        sun_rig(key_energy=4.2, key_from=(-0.6, -0.7, 0.55), rim_energy=1.6, rim_from=(0.8, 0.5, 0.25), fill=0.35)
        render_still(os.path.join(opts["render"], "ship_claude"), (0, 0.3, 0.6), 21, 20, -48, lens=50, size=opts["size"], samples=opts["samples"])
        render_still(os.path.join(opts["render"], "ship_claude_detail"), (1.0, 0.5, 1.0), 7.5, 24, -55, lens=50, size=opts["size"], samples=opts["samples"])
        render_still(os.path.join(opts["render"], "ship_claude_aft"), (0, -1, 0.6), 21, 16, 205, lens=50, size=opts["size"], samples=opts["samples"])


main()
