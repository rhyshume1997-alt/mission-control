"""Small landmark buildings placed on a planet's surface along the normal. NOT RUN."""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

from common import material, new_object, rng_for, style


def _shape(bm, shape, size):
    if shape == "workshop":
        bmesh.ops.create_cube(bm, size=size)
        top = bmesh.ops.create_cone(bm, cap_ends=True, segments=4, radius1=size * 0.8, radius2=0.0, depth=size * 0.6,
                                    matrix=Matrix.Translation((0, 0, size * 0.8)))
    elif shape in ("prism", "crystal", "spire"):
        bmesh.ops.create_cone(bm, cap_ends=True, segments=6 if shape == "crystal" else 4, radius1=size * 0.45, radius2=size * 0.05,
                              depth=size * (2.6 if shape == "spire" else 1.8), matrix=Matrix.Translation((0, 0, size)))
    elif shape in ("tower", "pylon"):
        bmesh.ops.create_cone(bm, cap_ends=True, segments=8, radius1=size * 0.25, radius2=size * 0.18,
                              depth=size * (3.0 if shape == "tower" else 2.0), matrix=Matrix.Translation((0, 0, size * 1.2)))
    elif shape == "dome":
        bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=6, radius=size * 0.7)
    elif shape == "dish":
        bmesh.ops.create_cone(bm, cap_ends=True, segments=10, radius1=size * 0.8, radius2=size * 0.1, depth=size * 0.35,
                              matrix=Matrix.Translation((0, 0, size * 1.1)))
        bmesh.ops.create_cone(bm, cap_ends=True, segments=6, radius1=size * 0.12, radius2=size * 0.1, depth=size * 1.1,
                              matrix=Matrix.Translation((0, 0, size * 0.55)))
    else:  # block
        bmesh.ops.create_cube(bm, size=size)


def scatter_landmarks(name, planet_obj, radius, count):
    """Merges every landmark into one mesh object per shape, so a planet adds only a few objects."""
    s = style(name)
    if count <= 0 or not s["landmarks"]:
        return []
    rng = rng_for(name, "landmarks")
    meshes = {shape: bmesh.new() for shape in s["landmarks"]}
    for _ in range(count):
        shape = rng.choice(s["landmarks"])
        # A uniform point on the sphere.
        z = rng.uniform(-1.0, 1.0)
        a = rng.uniform(0.0, math.tau)
        r = math.sqrt(1.0 - z * z)
        normal = Vector((r * math.cos(a), r * math.sin(a), z))
        size = radius * rng.uniform(0.035, 0.07)
        hit = planet_obj.closest_point_on_mesh(normal * radius * 2.0)  # (result, location, normal, index)
        location = hit[1] if hit[0] else normal * radius
        up = Vector((0, 0, 1))
        rotation = up.rotation_difference(normal).to_matrix().to_4x4()
        placement = Matrix.Translation(location) @ rotation @ Matrix.Rotation(rng.uniform(0, math.tau), 4, "Z")
        tmp = bmesh.new()
        _shape(tmp, shape, size)
        bmesh.ops.transform(tmp, matrix=placement, verts=tmp.verts)
        mesh = bpy.data.meshes.new("tmp")
        tmp.to_mesh(mesh)
        tmp.free()
        meshes[shape].from_mesh(mesh)
        bpy.data.meshes.remove(mesh)
    out = []
    for shape, bm in meshes.items():
        obj = new_object(f"Landmarks_{name}_{shape}", bm)
        obj.data.materials.append(material(f"{name}_{shape}", s["accent"], "building", emission_hex=s["glow"] if shape in ("crystal", "pylon") else None))
        out.append(obj)
    return out
