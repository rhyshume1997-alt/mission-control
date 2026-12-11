"""An ORIGINAL stylised miniature house for the Energy digital twin. Run inside Blender:

    blender.exe -b --python art/twin/blender/gen_house.py -- <output folder> [samples]

It is an illustrative model. It is deliberately NOT the layout of any real home. Each part of the energy story is one mesh
with a fixed name so the web page can select it: solar_panels, meter, house, ev_charger, ev, server, workstation, router,
battery_slot, grid_pole. Deterministic: no randomness, so a rerun gives the same model.

Outputs (in the output folder): house.glb, house.blend, house.webp (768 px render) and manifest.json (sizes, hashes, parts).
"""
import hashlib
import json
import math
import os
import sys

import bpy
import bmesh
from mathutils import Vector

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = argv[0] if argv else os.path.join(os.getcwd(), "twin-out")
SAMPLES = int(argv[1]) if len(argv) > 1 else 16
os.makedirs(OUT, exist_ok=True)


def lin(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgba(h, a=1.0):
    return (lin(((h >> 16) & 255) / 255), lin(((h >> 8) & 255) / 255), lin((h & 255) / 255), a)


MATS = {}


def mat(name, hex_value, rough=0.7, metal=0.0, emit=None, alpha=None):
    if name in MATS:
        return MATS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = rgba(hex_value)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if emit is not None:
        b.inputs["Emission Color"].default_value = rgba(emit)
        b.inputs["Emission Strength"].default_value = 1.6
    if alpha is not None:
        b.inputs["Alpha"].default_value = alpha
        m.blend_method = "BLEND" if hasattr(m, "blend_method") else None
    MATS[name] = m
    return m


# Palette: warm, soft, readable on a dark or light page.
WALL, TRIM, ROOF, FLOOR = 0xF1E6D2, 0xFFF8EA, 0x8C4F3F, 0xCDB892
GRASS, PLINTH, PATH = 0x7FAF6B, 0x5A4A3A, 0xBDB5A6
PANEL, PANEL_FRAME = 0x1D3A66, 0xC8CED6
METAL, DARK, LED_G, LED_A = 0x9AA3AE, 0x2A2E36, 0x55E08A, 0xFFB347
CAR, CAR_GLASS, TYRE = 0x4E86C6, 0xAFCBE6, 0x1B1B1F
GHOST = 0xB9C6D8


def clear():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)


def box(loc, size, material, rot=(0, 0, 0), bevel=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    if bevel:
        mod = o.modifiers.new("b", "BEVEL")
        mod.width = bevel
        mod.segments = 2
        bpy.ops.object.modifier_apply(modifier="b")
    o.data.materials.append(material)
    return o


def cyl(loc, r, depth, material, rot=(0, 0, 0), verts=24):
    bpy.ops.mesh.primitive_cylinder_add(vertices=verts, radius=r, depth=depth, location=loc, rotation=rot)
    o = bpy.context.active_object
    o.data.materials.append(material)
    return o


def prism_roof(x0, x1, y_front, y_back, z_eave, z_ridge, material):
    """A gable roof (ridge along X) as one closed mesh, with a thickness so it reads as a slab."""
    ym = (y_front + y_back) / 2
    t = 0.12
    verts = [
        (x0, y_front, z_eave), (x1, y_front, z_eave), (x1, ym, z_ridge), (x0, ym, z_ridge),
        (x0, y_back, z_eave), (x1, y_back, z_eave),
        (x0, y_front, z_eave - t), (x1, y_front, z_eave - t), (x1, ym, z_ridge - t), (x0, ym, z_ridge - t),
        (x0, y_back, z_eave - t), (x1, y_back, z_eave - t),
    ]
    faces = [(0, 1, 2, 3), (3, 2, 5, 4), (6, 9, 8, 7), (9, 10, 11, 8), (0, 6, 7, 1), (4, 5, 11, 10),
             (0, 3, 9, 6), (3, 4, 10, 9), (1, 7, 8, 2), (2, 8, 11, 5)]
    me = bpy.data.meshes.new("roof")
    me.from_pydata(verts, [], faces)
    me.update()
    o = bpy.data.objects.new("roof", me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(material)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    return o


def gable_wall(x, y0, y1, z0, z_ridge, material):
    ym = (y0 + y1) / 2
    verts = [(x, y0, z0), (x, y1, z0), (x, y1, z0 + 0.0), (x, ym, z_ridge)]
    me = bpy.data.meshes.new("gable")
    me.from_pydata([(x - 0.07, y0, z0), (x - 0.07, y1, z0), (x - 0.07, ym, z_ridge), (x + 0.07, y0, z0), (x + 0.07, y1, z0), (x + 0.07, ym, z_ridge)], [], [(0, 1, 2), (3, 5, 4), (0, 3, 4, 1), (1, 4, 5, 2), (2, 5, 3, 0)])
    me.update()
    o = bpy.data.objects.new("gable", me)
    bpy.context.collection.objects.link(o)
    o.data.materials.append(material)
    return o


def join(name, objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.active_object
    o.name = name
    o.data.name = name
    bpy.ops.object.shade_smooth() if False else None
    return o


def build():
    clear()
    parts = {}

    # Ground: a grass plinth with a path and a drive. A miniature, floating on a dark base.
    ground = [box((0, 0, -0.25), (15, 10.5, 0.5), mat("plinth", PLINTH)),
              box((0, 0, 0.04), (14.6, 10.1, 0.12), mat("grass", GRASS, 0.95)),
              box((6.1, -0.6, 0.11), (3.4, 6.2, 0.04), mat("path", PATH, 0.9)),
              box((0.0, -3.6, 0.11), (1.0, 2.2, 0.04), mat("path", PATH, 0.9))]
    join("ground", ground)

    # House: open at the front like a dolls' house, so the computers inside can be seen.
    wall, trim = mat("wall", WALL, 0.85), mat("trim", TRIM, 0.8)
    hx0, hx1, hy0, hy1, hz = -2.6, 2.6, -1.6, 2.4, 3.1
    OVER = 0.12
    pieces = [box((0, 0.4, 0.2), (hx1 - hx0 + 0.2, hy1 - hy0 + 0.2, 0.24), mat("floor", FLOOR, 0.75)),
              box((0, hy1 - 0.07, 0.2 + hz / 2), (hx1 - hx0, 0.14, hz), wall),
              box((hx0 + 0.07, 0.4, 0.2 + hz / 2), (0.14, hy1 - hy0, hz), wall),
              box((hx1 - 0.07, 0.4, 0.2 + hz / 2), (0.14, hy1 - hy0, hz), wall),
              box((0, hy0 - 0.02, 0.2 + hz + 0.04), (hx1 - hx0 + 0.3, 0.16, 0.12), trim),
              box((hx0 + 0.1, hy0 + 0.02, 0.2 + hz / 2), (0.14, 0.14, hz), trim),
              box((hx1 - 0.1, hy0 + 0.02, 0.2 + hz / 2), (0.14, 0.14, hz), trim),
              box((-1.2, hy1 - 0.16, 1.7), (0.9, 0.06, 0.9), mat("glass", CAR_GLASS, 0.1, emit=None)),
              box((1.2, hy1 - 0.16, 1.7), (0.9, 0.06, 0.9), mat("glass", CAR_GLASS, 0.1))]
    roof_mat = mat("roof", ROOF, 0.8)
    z_eave = 0.2 + hz + 0.15
    z_ridge = z_eave + 1.2
    pieces.append(prism_roof(hx0 - 0.3, hx1 + 0.3, hy0 - OVER, hy1 + OVER, z_eave, z_ridge, roof_mat))
    pieces.append(gable_wall(hx0 + 0.07, hy0 + 0.05, hy1 - 0.05, 0.2 + hz, z_ridge - 0.12, wall))
    pieces.append(gable_wall(hx1 - 0.07, hy0 + 0.05, hy1 - 0.05, 0.2 + hz, z_ridge - 0.12, wall))
    join("house", pieces)

    # Solar panels: a 4 by 2 array on the front (south) slope.
    ym = (hy0 - OVER + hy1 + OVER) / 2
    run = ym - (hy0 - OVER)
    ang = math.atan2(1.2, run)
    panels = []
    pm, fm = mat("panel", PANEL, 0.25, 0.3), mat("panel_frame", PANEL_FRAME, 0.5, 0.6)
    for i in range(4):
        for j in range(2):
            px = -1.95 + i * 1.3
            along = 0.62 + j * 0.78
            py = (hy0 - OVER) + along * math.cos(ang)
            pz = z_eave + along * math.sin(ang) + 0.07
            panels.append(box((px, py, pz), (1.2, 0.72, 0.05), fm, rot=(ang, 0, 0)))
            panels.append(box((px, py - 0.012 * math.sin(ang), pz + 0.02), (1.1, 0.62, 0.05), pm, rot=(ang, 0, 0)))
    join("solar_panels", panels)

    # Grid: a pole with a cross arm and a sagging wire to the meter on the left wall.
    metal, dark = mat("metal", METAL, 0.4, 0.7), mat("dark", DARK, 0.6)
    pole = [cyl((-5.2, -0.3, 2.3), 0.09, 4.4, mat("wood", 0x7A5C3E, 0.9), verts=12),
            box((-5.2, -0.3, 4.15), (0.12, 1.0, 0.1), mat("wood", 0x7A5C3E, 0.9))]
    for k in range(8):  # the wire as short segments along a sag
        t0, t1 = k / 8, (k + 1) / 8
        def pt(t):
            x = -5.2 + (hx0 - 0.35 + 5.2) * t
            return Vector((x, -0.3 + (0.2 - -0.3) * t, 4.2 - 2.4 * t - 0.45 * math.sin(math.pi * t)))
        a, b = pt(t0), pt(t1)
        mid = (a + b) / 2
        d = b - a
        w = cyl(mid, 0.025, d.length, dark, verts=6)
        w.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    wires = [o for o in bpy.context.scene.objects if o.type == "MESH" and o.name.startswith("Cylinder") and o.data.vertices.__len__() == 12]
    pole_objs = pole + wires
    join("grid_pole", pole_objs)

    # Meter: a box on the left wall with a round dial and a small LED.
    meter = [box((hx0 - 0.2, -0.1, 1.5), (0.26, 0.62, 0.8), mat("meter_body", 0xDDE3EA, 0.5)),
             cyl((hx0 - 0.35, -0.1, 1.62), 0.2, 0.06, mat("dial", 0x20242B, 0.3), rot=(0, math.pi / 2, 0)),
             cyl((hx0 - 0.39, -0.1, 1.62), 0.15, 0.03, mat("dial_face", 0xF4F1E8, 0.4), rot=(0, math.pi / 2, 0)),
             box((hx0 - 0.35, -0.1, 1.28), (0.05, 0.12, 0.06), mat("led", LED_G, 0.3, emit=LED_G))]
    join("meter", meter)

    # EV charger: a pedestal on the drive with a coiled cable. The car is a generic stylised hatchback.
    ev_ch = [box((3.5, -1.7, 0.8), (0.36, 0.3, 1.3), mat("charger", 0xF3F5F7, 0.35)),
             box((3.5, -1.86, 1.15), (0.2, 0.04, 0.28), mat("charger_screen", 0x20242B, 0.2)),
             box((3.5, -1.88, 1.15), (0.1, 0.02, 0.16), mat("charger_led", LED_G, 0.3, emit=LED_G)),
             box((3.5, -1.7, 0.2), (0.5, 0.45, 0.16), mat("charger_base", 0x6B7280, 0.5))]
    for k in range(10):  # a cable looping down to the car
        t = k / 10
        ev_ch.append(cyl((3.5 + 0.55 * t, -1.9 - 0.65 * t, 0.9 - 0.45 * math.sin(t * math.pi * 0.9) - 0.1 * t), 0.04, 0.2, dark, verts=8))
    join("ev_charger", ev_ch)
    car_m, glass_m, tyre_m = mat("car", CAR, 0.35, 0.2), mat("car_glass", CAR_GLASS, 0.1), mat("tyre", TYRE, 0.9)
    cx, cy = 4.7, -1.9
    car = [box((cx, cy, 0.62), (1.7, 3.8, 0.62), car_m, bevel=0.14),
           box((cx, cy - 0.15, 1.12), (1.5, 2.0, 0.55), car_m, bevel=0.2),
           box((cx, cy - 0.15, 1.16), (1.52, 1.84, 0.4), glass_m, bevel=0.14),
           box((cx - 0.55, cy + 1.9, 0.7), (0.3, 0.06, 0.12), mat("tail", 0xFF5B5B, 0.3, emit=0xFF5B5B)),
           box((cx + 0.55, cy + 1.9, 0.7), (0.3, 0.06, 0.12), mat("tail", 0xFF5B5B, 0.3, emit=0xFF5B5B)),
           box((cx - 0.55, cy - 1.9, 0.7), (0.3, 0.06, 0.12), mat("head", 0xFFF3C4, 0.3, emit=0xFFF3C4)),
           box((cx + 0.55, cy - 1.9, 0.7), (0.3, 0.06, 0.12), mat("head", 0xFFF3C4, 0.3, emit=0xFFF3C4)),
           box((cx - 0.9, cy - 0.0, 0.45), (0.04, 1.0, 0.12), mat("port", LED_G, 0.3, emit=LED_G))]
    for sx in (-0.88, 0.88):
        for sy in (-1.2, 1.2):
            car.append(cyl((cx + sx, cy + sy, 0.36), 0.36, 0.26, tyre_m, rot=(0, math.pi / 2, 0)))
    join("ev", car)

    # Battery slot: only a ghost outline of where a battery could go. It is a placeholder, not equipment.
    gx, gy, gz = hx0 - 0.5, -0.25 + 1.45, 0.95
    ghost_edge = mat("ghost_edge", GHOST, 0.6, emit=GHOST)
    slot = [box((gx, gy, gz), (0.5, 0.95, 1.5), mat("ghost", GHOST, 0.2, alpha=0.25))]
    sx_, sy_, sz_ = 0.25, 0.475, 0.75
    for ex in (-1, 1):
        for ey in (-1, 1):
            slot.append(box((gx + ex * sx_, gy + ey * sy_, gz), (0.04, 0.04, 1.5), ghost_edge))
    for ez in (-1, 1):
        for ex in (-1, 1):
            slot.append(box((gx + ex * sx_, gy, gz + ez * sz_), (0.04, 0.95, 0.04), ghost_edge))
        for ey in (-1, 1):
            slot.append(box((gx, gy + ey * sy_, gz + ez * sz_), (0.5, 0.04, 0.04), ghost_edge))
    join("battery_slot", slot)

    # Inside: a server box (left, back), a router on a shelf (centre), a workstation desk (right).
    server = [box((-1.3, 0.55, 0.95), (0.7, 0.8, 1.35), mat("server_case", 0x3A4150, 0.45, 0.4), bevel=0.04),
              box((-1.3, 0.13, 1.45), (0.56, 0.03, 0.14), mat("srv_bay", 0x1E222B, 0.3)),
              box((-1.3, 0.13, 1.1), (0.56, 0.03, 0.14), mat("srv_bay", 0x1E222B, 0.3)),
              box((-1.3, 0.13, 0.75), (0.56, 0.03, 0.14), mat("srv_bay", 0x1E222B, 0.3)),
              box((-1.1, 0.12, 1.45), (0.06, 0.03, 0.06), mat("led_g", LED_G, 0.3, emit=LED_G)),
              box((-1.1, 0.12, 1.1), (0.06, 0.03, 0.06), mat("led_a", LED_A, 0.3, emit=LED_A))]
    join("server", server)
    router = [box((0.1, 2.2, 1.4), (1.1, 0.06, 0.08), mat("shelf", 0xB08968, 0.8)),
              box((0.1, 2.2, 1.51), (0.5, 0.3, 0.14), mat("router_body", 0xF6F6F6, 0.4)),
              cyl((-0.1, 2.32, 1.78), 0.015, 0.4, mat("router_ant", 0x2A2E36, 0.5), verts=8),
              cyl((0.3, 2.32, 1.78), 0.015, 0.4, mat("router_ant", 0x2A2E36, 0.5), verts=8),
              box((0.1, 2.04, 1.52), (0.3, 0.02, 0.03), mat("router_led", 0x6FB5FF, 0.3, emit=0x6FB5FF))]
    join("router", router)
    ws = [box((1.45, 0.9, 0.78), (1.3, 0.7, 0.06), mat("desk", 0xB08968, 0.7)),
          box((0.88, 0.9, 0.5), (0.06, 0.6, 0.55), mat("desk_leg", 0x8A6A4C, 0.7)),
          box((2.02, 0.9, 0.5), (0.06, 0.6, 0.55), mat("desk_leg", 0x8A6A4C, 0.7)),
          box((1.45, 1.05, 1.2), (0.78, 0.05, 0.46), mat("screen_bezel", 0x15181D, 0.3)),
          box((1.45, 1.02, 1.2), (0.7, 0.02, 0.4), mat("screen", 0x4FA3FF, 0.2, emit=0x2E6FB8)),
          box((1.45, 1.05, 0.92), (0.08, 0.06, 0.2), dark),
          box((1.95, 0.85, 1.08), (0.26, 0.5, 0.56), mat("pc_case", 0x2E333D, 0.4, 0.3), bevel=0.03),
          box((1.95, 0.58, 1.2), (0.16, 0.02, 0.03), mat("pc_led", 0xB68CFF, 0.3, emit=0xB68CFF)),
          box((1.35, 0.71, 0.82), (0.5, 0.18, 0.025), dark)]
    join("workstation", ws)

    for o in bpy.context.scene.objects:
        if o.type == "MESH":
            o.select_set(False)
            for p in o.data.polygons:
                p.use_smooth = False
    names = ["ground", "house", "solar_panels", "grid_pole", "meter", "ev_charger", "ev", "battery_slot", "server", "router", "workstation"]
    return names


def render(path):
    sc = bpy.context.scene
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = rgba(0xD9E4F0)
    bg.inputs["Strength"].default_value = 0.8
    sc.world = world
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 3.4
    sun.rotation_euler = (math.radians(48), math.radians(8), math.radians(-32))
    bpy.context.collection.objects.link(sun)
    fill = bpy.data.objects.new("fill", bpy.data.lights.new("fill", "AREA"))
    fill.data.energy = 220
    fill.data.size = 6
    fill.location = (-6, -9, 6)
    fill.rotation_euler = (math.radians(60), 0, math.radians(-30))
    bpy.context.collection.objects.link(fill)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.lens = 38
    cam.location = (-3.5, -13.5, 6.4)
    target = Vector((0.5, 0.3, 1.2))
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(cam)
    sc.camera = cam
    sc.render.engine = "BLENDER_EEVEE"
    sc.eevee.taa_render_samples = SAMPLES
    sc.render.resolution_x = sc.render.resolution_y = 768
    sc.render.film_transparent = False
    sc.view_settings.view_transform = "Standard"
    sc.render.image_settings.file_format = "WEBP"
    sc.render.image_settings.quality = 88
    sc.render.filepath = path
    bpy.ops.render.render(write_still=True)
    for o in (sun, fill, cam):
        bpy.data.objects.remove(o)


def sha(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        h.update(f.read())
    return h.hexdigest()


names = build()
glb = os.path.join(OUT, "house.glb")
bpy.ops.export_scene.gltf(filepath=glb, export_format="GLB", export_apply=True, export_cameras=False, export_lights=False)
render(os.path.join(OUT, "house.webp"))
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(OUT, "house.blend"), compress=True)
files = {n: {"bytes": os.path.getsize(os.path.join(OUT, n)), "sha256": sha(os.path.join(OUT, n))} for n in ("house.glb", "house.blend", "house.webp")}
manifest = {
    "name": "Illustrative energy house",
    "note": "An original stylised miniature. It is not the layout of any real home and shows no real equipment.",
    "generator": "art/twin/blender/gen_house.py",
    "blender": bpy.app.version_string,
    "parts": names,
    "selectable": ["solar_panels", "meter", "house", "ev_charger", "ev", "server", "workstation", "router", "battery_slot", "grid_pole"],
    "render": {"engine": "BLENDER_EEVEE", "samples": SAMPLES, "size": 768},
    "files": files,
}
with open(os.path.join(OUT, "manifest.json"), "w") as f:
    json.dump(manifest, f, indent=2)
print("TWIN OK", json.dumps({k: v["bytes"] for k, v in files.items()}))
