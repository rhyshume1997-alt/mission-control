"""Helpers shared by the generators. NOT RUN: written without Blender installed. Run inside Blender (see build_all.py)."""
import math
import random

import bpy  # noqa: F401  (only available inside Blender)
import bmesh

from art_direction import MATERIALS, PALETTE


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def colour(hex_value, alpha=1.0):
    r = ((hex_value >> 16) & 255) / 255.0
    g = ((hex_value >> 8) & 255) / 255.0
    b = (hex_value & 255) / 255.0
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), alpha)


def rng_for(name, salt=""):
    """A random generator that gives the same numbers for the same world every time."""
    return random.Random(f"{name}:{salt}")


def clear_scene():
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.materials):
        for item in list(block):
            if item.users == 0:
                block.remove(item)


def material(name, hex_value, kind="surface", emission_hex=None, vertex_colour=False):
    """A Principled BSDF material. Vertex colour is added by the generators, so no image textures are needed."""
    spec = MATERIALS.get(kind, MATERIALS["surface"])
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = colour(hex_value)
    bsdf.inputs["Metallic"].default_value = spec.get("metallic", 0.0)
    bsdf.inputs["Roughness"].default_value = spec.get("roughness", 0.8)
    if "alpha" in spec:
        bsdf.inputs["Alpha"].default_value = spec["alpha"]
        if hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND"
    if vertex_colour:
        node = mat.node_tree.nodes.new("ShaderNodeVertexColor")
        node.layer_name = "Col"
        mat.node_tree.links.new(node.outputs["Color"], bsdf.inputs["Base Color"])
    if emission_hex is not None:
        bsdf.inputs["Emission Color"].default_value = colour(emission_hex)
        bsdf.inputs["Emission Strength"].default_value = spec.get("emission_strength", 1.0)
    return mat


def hash_noise(x, y, z, seed):
    """Cheap deterministic value noise in [-1, 1] from integer lattice points, trilinearly blended."""
    def lattice(ix, iy, iz):
        n = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 1274126177) & 0xFFFFFFFF
        n = (n ^ (n >> 13)) * 1274126177 & 0xFFFFFFFF
        return ((n ^ (n >> 16)) & 0xFFFF) / 32767.5 - 1.0

    ix, iy, iz = math.floor(x), math.floor(y), math.floor(z)
    fx, fy, fz = x - ix, y - iy, z - iz
    fx, fy, fz = (fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy), fz * fz * (3 - 2 * fz))
    out = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (fx if dx else 1 - fx) * (fy if dy else 1 - fy) * (fz if dz else 1 - fz)
                out += w * lattice(ix + dx, iy + dy, iz + dz)
    return out


def fbm(x, y, z, seed, octaves=4):
    total, amp, freq = 0.0, 0.5, 1.0
    for i in range(octaves):
        total += amp * hash_noise(x * freq, y * freq, z * freq, seed + i)
        amp *= 0.5
        freq *= 2.0
    return total


def new_object(name, bm):
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def paint_vertices(obj, colour_fn, layer_name="Col"):
    """Writes a per-corner colour attribute from colour_fn(vertex_co) -> (r, g, b, a) in linear space."""
    mesh = obj.data
    layer = mesh.color_attributes.new(name=layer_name, type="BYTE_COLOR", domain="CORNER")
    for poly in mesh.polygons:
        for loop_index in poly.loop_indices:
            co = mesh.vertices[mesh.loops[loop_index].vertex_index].co
            layer.data[loop_index].color = colour_fn(co)


def add_decimate_lod(obj, ratio, suffix):
    """A decimated copy named <name>_<suffix>. Modifiers are applied when exporting."""
    copy = obj.copy()
    copy.data = obj.data.copy()
    copy.name = f"{obj.name.rsplit('_LOD', 1)[0]}_{suffix}"
    copy.data.name = copy.name
    bpy.context.collection.objects.link(copy)
    if ratio < 1.0:
        mod = copy.modifiers.new("lod_decimate", "DECIMATE")
        mod.ratio = ratio
    return copy


def style(name):
    return PALETTE[name]
