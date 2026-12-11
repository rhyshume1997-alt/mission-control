"""Ozo's central command station: a royal blue and white spindle with a habitat ring, six spokes, lab and command modules,
four solar array wings, docking ports with lights and window emissives. Three levels of detail in one glTF.

  blender -b --factory-startup -t 2 -P art/universe/blender/real/real_station_ozo.py -- --out art/universe/export/real --render art/universe/renders/real
Budgets (asserted): LOD0 < 30,000 triangles, LOD1 < 8,000, LOD2 < 1,500. The station's axis is glTF +Y; the ring lies in the XZ plane.
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402

from real_lib import (Builder, MaterialLibrary, clear_scene, descendants, empty, make_surface_textures, parse_args,  # noqa: E402
                      render_still, sun_rig, world_stars)

BLUE, WHITE, GOLD = 0x2A52C8, 0xF4F7FC, 0xFFD479
BUDGET = {"LOD0": 30000, "LOD1": 8000, "LOD2": 1500}
DETAIL = {
    "LOD0": dict(ring=48, seg=24, inset=0.12, cells=True, greebles=90, spokes_truss=True, ports=True),
    "LOD1": dict(ring=24, seg=12, inset=0.0, cells=False, greebles=14, spokes_truss=False, ports=True),
    "LOD2": dict(ring=8, seg=6, inset=0.0, cells=False, greebles=0, spokes_truss=False, ports=False),
}
MATS = {}
RING_R, RING_W, RING_H = 17.0, 3.2, 2.6


def build_lod(lod, root):
    d = DETAIL[lod]
    holder = empty(lod, parent=root)
    b = Builder(f"Station_{lod}", MATS)
    rng = random.Random(9)
    seg, inset = d["seg"], d["inset"]
    # ---- Spindle ---------------------------------------------------------------------------------------------------
    b.cyl("Hull_White", (0, 0, -9), (0, 0, 9), 2.6, 2.6, seg, panel=inset)
    b.cyl("Hull_Blue", (0, 0, 2.5), (0, 0, 6.0), 2.75, 2.75, seg, panel=inset)
    b.cyl("Hull_Blue", (0, 0, -6.0), (0, 0, -2.5), 2.75, 2.75, seg, panel=inset)
    b.cyl("Hull_White", (0, 0, 9), (0, 0, 11.2), 2.6, 1.6, seg, panel=inset)
    b.cyl("Hull_White", (0, 0, -9), (0, 0, -11.2), 2.6, 1.6, seg, panel=inset)
    b.cyl("Hull_Gold", (0, 0, 11.2), (0, 0, 11.7), 1.4, 1.4, seg)
    b.cyl("Hull_Gold", (0, 0, -11.2), (0, 0, -11.7), 1.4, 1.4, seg)
    b.sphere("Hull_Blue", (0, 0, 0), 3.4, seg, max(6, seg // 2), squash=(1, 1, 0.55))  # central collar
    # ---- Habitat ring ----------------------------------------------------------------------------------------------
    n = d["ring"]
    step = 2 * math.pi / n
    chord = 2 * RING_R * math.sin(step / 2) * 1.01
    for i in range(n):
        a = i * step
        x, y = RING_R * math.cos(a), RING_R * math.sin(a)
        mat = "Hull_Blue" if (i // 2) % 2 == 0 else "Hull_White"
        b.box(mat, (x, y, 0), (RING_W, chord, RING_H), rot=(0, 0, a), panel=inset * 0.7)
        # window strip on the outer rim, lit on most segments
        if i % 4 != 3 or lod == "LOD2":
            ox, oy = (RING_R + RING_W / 2 + 0.02) * math.cos(a), (RING_R + RING_W / 2 + 0.02) * math.sin(a)
            b.box("Window_Glow", (ox, oy, 0.35), (0.05, chord * 0.62, 0.32), rot=(0, 0, a))
        if d["cells"]:
            ix, iy = (RING_R - RING_W / 2 - 0.02) * math.cos(a), (RING_R - RING_W / 2 - 0.02) * math.sin(a)
            b.box("Window_Glow", (ix, iy, 0.5), (0.05, chord * 0.5, 0.26), rot=(0, 0, a))
            b.box("Hull_Dark", (x, y, RING_H / 2 + 0.07), (RING_W * 0.5, chord * 0.5, 0.12), rot=(0, 0, a))
    if lod != "LOD2":
        b.torus("Brushed_Steel", (0, 0, RING_H / 2 + 0.01), RING_R, 0.08, major_seg=max(24, n * 2), minor_seg=5)
        b.torus("Brushed_Steel", (0, 0, -RING_H / 2 - 0.01), RING_R, 0.08, major_seg=max(24, n * 2), minor_seg=5)
    # ---- Spokes ----------------------------------------------------------------------------------------------------------
    for k in range(6):
        a = k * math.pi / 3 + math.pi / 6
        c, s = math.cos(a), math.sin(a)
        b.cyl("Hull_White", (2.5 * c, 2.5 * s, 0), ((RING_R - RING_W / 2) * c, (RING_R - RING_W / 2) * s, 0), 0.85, 0.85, max(8, seg // 2), panel=inset * 0.5)
        if d["spokes_truss"]:
            for t in (0.3, 0.55, 0.8):
                px, py = (2.5 + (RING_R - RING_W / 2 - 2.5) * t) * c, (2.5 + (RING_R - RING_W / 2 - 2.5) * t) * s
                b.torus("Brushed_Steel", (px, py, 0), 0.9, 0.06, major_seg=12, minor_seg=4, rot=(math.radians(90), 0, a + math.pi / 2))
    # ---- Modules on the spindle (labs and command) ----------------------------------------------------------------------
    for s in (-1, 1):
        zc = s * 7.0
        for k in range(3 if lod != "LOD2" else 0):
            a = k * 2 * math.pi / 3 + (0.5 if s > 0 else 0)
            mx, my = 4.6 * math.cos(a), 4.6 * math.sin(a)
            b.cyl("Hull_White", (mx, my, zc - 2.2), (mx, my, zc + 2.2), 1.3, 1.3, seg, panel=inset)
            b.sphere("Hull_Blue", (mx, my, zc + 2.2), 1.3, max(8, seg), max(5, seg // 2), squash=(1, 1, 0.6))
            b.cyl("Brushed_Steel", (mx * 0.5, my * 0.5, zc), (mx, my, zc), 0.25, 0.25, 8)
            b.box("Window_Glow", (mx * 1.0 + 1.28 * math.cos(a), my * 1.0 + 1.28 * math.sin(a), zc), (0.05, 0.9, 2.2), rot=(0, 0, a))
    # Command bridge: a faceted dome on the upper end, with a window band.
    b.sphere("Hull_Blue", (0, 0, 9.0), 2.2, seg, max(6, seg // 2), squash=(1, 1, 0.7))
    b.cyl("Window_Glow", (0, 0, 9.5), (0, 0, 10.0), 2.28, 2.28, seg)
    # ---- Solar arrays: two masts with two wings each ----------------------------------------------------------------------
    for s in (-1, 1):
        zc = s * 4.0
        b.cyl("Brushed_Steel", (2.4, 0, zc), (9.0, 0, zc), 0.2, 0.2, 8)
        b.cyl("Brushed_Steel", (-2.4, 0, zc), (-9.0, 0, zc), 0.2, 0.2, 8)
        for sx in (-1, 1):
            for j, (x0, x1) in enumerate(((9.0, 16.0), (16.2, 23.2))):
                cx = sx * (x0 + x1) / 2
                if lod == "LOD2" and j:
                    continue
                b.box("Solar_Cells", (cx, 0, zc), ((x1 - x0), 0.1, 7.6 if lod != "LOD2" else 6), panel=0.0)
                b.box("Hull_White", (cx, 0.0, zc - 3.9), ((x1 - x0) + 0.2, 0.18, 0.2))
                b.box("Hull_White", (cx, 0.0, zc + 3.9), ((x1 - x0) + 0.2, 0.18, 0.2))
                if lod == "LOD0":
                    for q in range(1, 6):
                        b.box("Hull_White", (sx * (x0 + (x1 - x0) * q / 6), 0, zc), (0.1, 0.16, 7.7))
    # ---- Docking ports: four on the ring rim, two on the spindle ends, each with a lit collar --------------------------------
    ports = []
    if d["ports"]:
        for k in range(4):
            a = k * math.pi / 2 + math.pi / 4
            c, s = math.cos(a), math.sin(a)
            r0 = RING_R + RING_W / 2
            b.cyl("Hull_Dark", (r0 * c, r0 * s, 0), ((r0 + 1.8) * c, (r0 + 1.8) * s, 0), 1.0, 1.0, seg)
            b.torus("Brushed_Steel", ((r0 + 1.85) * c, (r0 + 1.85) * s, 0), 1.2, 0.12, major_seg=max(12, seg), minor_seg=5, rot=(math.radians(90), 0, a + math.pi / 2))
            for q in range(8 if lod == "LOD0" else 4):
                qa = q * 2 * math.pi / (8 if lod == "LOD0" else 4)
                # lights ring the collar face: local axes are radial (c, s), tangent (-s, c) and Z
                tx, ty = -s * math.cos(qa) * 1.3, c * math.cos(qa) * 1.3
                b.box("Dock_Lights", ((r0 + 1.9) * c + tx, (r0 + 1.9) * s + ty, math.sin(qa) * 1.3), (0.14, 0.14, 0.14))
        for sz in (-1, 1):
            b.cyl("Hull_Dark", (0, 0, sz * 11.7), (0, 0, sz * 12.9), 1.0, 1.0, seg)
            b.torus("Brushed_Steel", (0, 0, sz * 12.95), 1.2, 0.12, major_seg=max(12, seg), minor_seg=5)
            for q in range(6 if lod == "LOD0" else 3):
                qa = q * 2 * math.pi / (6 if lod == "LOD0" else 3)
                b.box("Dock_Lights", (1.3 * math.cos(qa), 1.3 * math.sin(qa), sz * 13.0), (0.14, 0.14, 0.14))
    # ---- Comms dish, antennas, beacons --------------------------------------------------------------------------------------
    if lod != "LOD2":
        b.cyl("Brushed_Steel", (0, 0, 11.7), (0, 0, 13.6), 0.12, 0.12, 6)
        b.lathe("Hull_White", [(0.0, 13.6), (0.7, 13.7), (1.5, 14.0), (2.0, 14.5)], seg=seg, xf=None)
    for k in range(4):
        a = k * math.pi / 2
        b.sphere("Nav_Strobe" if k % 2 == 0 else "Nav_Red", ((RING_R + RING_W / 2 + 0.2) * math.cos(a), (RING_R + RING_W / 2 + 0.2) * math.sin(a), RING_H / 2 + 0.1), 0.18, 8, 6)
    b.sphere("Nav_Strobe", (0, 0, -13.1), 0.2, 8, 6)
    for i in range(d["greebles"]):
        a = rng.uniform(0, 2 * math.pi)
        r = rng.choice([RING_R + RING_W / 2, 2.6, RING_R - RING_W / 2])
        z = rng.uniform(-RING_H / 2, RING_H / 2) if r > 5 else rng.uniform(-8, 8)
        sx = rng.uniform(0.15, 0.5)
        b.box(rng.choice(["Hull_Dark", "Brushed_Steel", "Hull_Gold"]), (r * math.cos(a) * 1.0, r * math.sin(a) * 1.0, z), (sx, sx * rng.uniform(0.6, 1.4), rng.uniform(0.1, 0.4)), rot=(0, 0, a), bevel=0.01)
    objs, tris = b.build(parent=holder, uv_scale=0.18)
    return tris


def main():
    opts = parse_args()
    clear_scene()
    tex = make_surface_textures(os.path.join(opts["out"], "tex"), "ozo_station", size=1024, seed=17)
    lib = MaterialLibrary(tex)
    MATS.update({
        "Hull_Blue": lib.painted_metal("Hull_Blue", BLUE, clearcoat=0.4),
        "Hull_White": lib.painted_metal("Hull_White", WHITE, clearcoat=0.35),
        "Hull_Gold": lib.painted_metal("Hull_Gold", GOLD, metallic=0.85),
        "Hull_Dark": lib.dark_metal("Hull_Dark", 0x1a1d24),
        "Brushed_Steel": lib.brushed_metal("Brushed_Steel", 0xB4B8BF),
        "Solar_Cells": lib.solar_cells("Solar_Cells", 0x233a8a),
        "Window_Glow": lib.emissive("Window_Glow", 0xFFE2A8, 1.0, 0x2a2010),
        "Dock_Lights": lib.emissive("Dock_Lights", 0x7FD6FF, 1.0, 0x082030),
        "Nav_Red": lib.emissive("Nav_Red", 0xFF1A1A, 1.0, 0x300000),
        "Nav_Strobe": lib.emissive("Nav_Strobe", 0xFFFFFF, 1.0, 0x303030),
    })
    root = empty("Station_Ozo")
    counts = {}
    for lod in ("LOD0", "LOD1", "LOD2"):
        counts[lod] = build_lod(lod, root)
        assert counts[lod] < BUDGET[lod], f"{lod} {counts[lod]} over budget {BUDGET[lod]}"
        print(f"  {lod}: {counts[lod]} triangles")
    glb = os.path.join(opts["out"], "station_ozo.glb")
    objs = [root] + descendants(root)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", use_selection=True, export_apply=True, export_yup=True, export_animations=False)
    print(f"  glb {os.path.getsize(glb) / 1024:.0f} KB {counts}")
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(opts["out"], "station_ozo.blend"), compress=True)
    if opts["render"]:
        for o in objs:
            if o.name in ("LOD1", "LOD2"):
                for c in descendants(o) + [o]:
                    c.hide_render = True
        world_stars(ambient=0.012)
        sun_rig(key_energy=4.5, key_from=(-0.6, -0.7, 0.55), rim_energy=1.4, rim_from=(0.8, 0.5, -0.2), fill=0.3)
        render_still(os.path.join(opts["render"], "station_ozo"), (0, 0, 0), 62, 22, -35, lens=50, size=opts["size"], samples=opts["samples"])


main()
