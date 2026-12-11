"""A procedural miniature planet: displaced icosphere, two-tone height colouring, then landmarks. NOT RUN."""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

from art_direction import LOD
from common import colour, fbm, material, new_object, paint_vertices, rng_for, style
from gen_landmarks import scatter_landmarks
from gen_rings import make_ring


def make_planet(name, radius=1.0, lod="LOD0", with_ring=True):
    s = style(name)
    spec = LOD[lod]
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=spec["ico_subdivisions"], radius=radius)
    seed = abs(hash(name)) % 10007
    amplitude = 0.06 + 0.16 * s["roughness"]
    for v in bm.verts:
        p = v.co.normalized()
        h = fbm(p.x * 2.2, p.y * 2.2, p.z * 2.2, seed)
        ridge = abs(fbm(p.x * 4.5, p.y * 4.5, p.z * 4.5, seed + 77))
        v.co = p * radius * (1.0 + amplitude * (h + 0.35 * ridge))
    for f in bm.faces:
        f.smooth = False
    obj = new_object(f"Planet_{name}_{lod}", bm)

    base, accent = colour(s["base"]), colour(s["accent"])

    def surface_colour(co):
        height = (co.length / radius - 1.0) / (amplitude * 1.4) * 0.5 + 0.5
        height = max(0.0, min(1.0, height))
        return tuple(base[i] * (1.0 - height * 0.55) + accent[i] * height * 0.55 for i in range(3)) + (1.0,)

    paint_vertices(obj, surface_colour)
    obj.data.materials.append(material(f"{name}_surface", s["base"], "surface", vertex_colour=True))

    objects = [obj]
    count = int(s["landmark_count"] * spec["max_landmarks_factor"])
    objects += scatter_landmarks(name, obj, radius, count)
    if with_ring and s["ring"] is not None and lod != "LOD2":
        objects.append(make_ring(name, radius))
    return objects
