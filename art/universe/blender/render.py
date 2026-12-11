"""Eevee renders with a transparent background: the lighting rig and camera presets from art_direction.py. Run inside Blender."""
import math

import bpy
from mathutils import Vector

from art_direction import CAMERA_PRESETS, LIGHTING_RIG
from common import colour


def setup_rig():
    fill = LIGHTING_RIG["fill"]
    world = bpy.data.worlds.new("fill")
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.35, 0.4, 0.55, 1.0)
    bg.inputs["Strength"].default_value = fill["strength"]
    bpy.context.scene.world = world
    for key in ("key", "rim"):
        spec = LIGHTING_RIG[key]
        data = bpy.data.lights.new(key, spec["type"])
        data.energy = spec["energy"]
        data.color = colour(spec["colour"])[:3]
        obj = bpy.data.objects.new(key, data)
        obj.rotation_euler = tuple(math.radians(a) for a in spec["rotation_deg"])
        bpy.context.collection.objects.link(obj)


def render_to(path, objects, preset="hero", size=640, samples=24):
    scene = bpy.context.scene
    setup_rig()
    cam_data = bpy.data.cameras.new("cam")
    spec = CAMERA_PRESETS[preset]
    cam_data.lens = spec["lens_mm"]
    cam = bpy.data.objects.new("cam", cam_data)
    bpy.context.collection.objects.link(cam)
    r = 1.0
    ringed = any(o.name.startswith("Ring_") for o in objects)
    d = spec["distance"] * r * (1.65 if ringed else 1.0)
    el, az = math.radians(spec["elevation_deg"]), math.radians(spec["azimuth_deg"])
    cam.location = (d * math.cos(el) * math.sin(az), -d * math.cos(el) * math.cos(az), d * math.sin(el))
    cam.rotation_euler = (Vector((0, 0, 0)) - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = samples
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "WEBP"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
