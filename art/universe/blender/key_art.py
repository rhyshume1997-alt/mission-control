"""The cinematic 'world select' key art: the main worlds arranged around Ozo's station, rendered once.

Run: blender -b --factory-startup -t 4 -P art/universe/blender/key_art.py -- --render art/universe/renders
"""
import math
import os
import random
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)

import bpy  # noqa: E402
from mathutils import Vector  # noqa: E402

from common import clear_scene, colour, material  # noqa: E402
from gen_planet import make_planet  # noqa: E402
from gen_station import make_station  # noqa: E402
from render import setup_rig  # noqa: E402

# name, position (x right, y away from camera, z up), scale
LAYOUT = [
    ("station_ozo", (0.0, 3.0, 0.3), 1.5),
    ("claude", (-6.6, -0.8, -0.3), 2.0),
    ("chatgpt", (6.0, -1.2, 0.8), 1.9),
    ("gemini", (-1.6, -6.5, 1.3), 1.0),
    ("station_sys", (4.2, -5.0, -2.4), 0.65),
    ("grok", (3.4, 7.5, 1.8), 1.5),
    ("qwen", (-5.2, 7.5, 2.4), 1.6),
    ("meta", (8.5, 4.2, -0.5), 1.3),
    ("codex", (-3.3, -2.8, -2.0), 0.6),
]


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out = argv[argv.index("--render") + 1] if "--render" in argv else "art/universe/renders"
    clear_scene()
    for key, loc, scale in LAYOUT:
        parts = make_station(key.split("_")[1]) if key.startswith("station_") else make_planet(key, lod="LOD0")
        for obj in parts:
            obj.location = Vector(loc)
            obj.scale = (scale, scale, scale)
    rng = random.Random("stars")
    for _ in range(260):
        d = Vector((rng.uniform(-1, 1), rng.uniform(0.35, 1), rng.uniform(-0.5, 0.8))).normalized() * 90
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=rng.uniform(0.05, 0.16), location=d)
        star = bpy.context.object
        star.data.materials.append(material("star", 0xffffff, "emissive_window", emission_hex=0xdfe8ff))
    setup_rig()
    scene = bpy.context.scene
    world = scene.world
    world.node_tree.nodes["Background"].inputs["Color"].default_value = colour(0x070b1c)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 1.0
    cam_data = bpy.data.cameras.new("key_cam")
    cam_data.lens = 32
    cam = bpy.data.objects.new("key_cam", cam_data)
    bpy.context.collection.objects.link(cam)
    cam.location = (0.0, -21.0, 4.5)
    cam.rotation_euler = (Vector((0, 1.5, 0.2)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = 48
    scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
    scene.render.film_transparent = False
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.color_mode = "RGB"
    os.makedirs(out, exist_ok=True)
    scene.render.filepath = os.path.join(os.path.abspath(out), "key-art-world-select.webp")
    bpy.ops.render.render(write_still=True)
    print("rendered", scene.render.filepath)


main()
