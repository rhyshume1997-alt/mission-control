"""Shared planet pipeline for the realistic worlds: terrain height, albedo, normal, roughness, night-side lights and a cloud
layer, all computed on an equirectangular grid from one displacement field; then a displaced Blender sphere that uses those
maps, a glTF export, and a 1024 px beauty still. Run inside Blender; see real_planet_claude.py and real_planet_project.py."""
import math
import os
import time

import bmesh
import bpy
import numpy as np
from mathutils import Vector

from real_lib import (Builder, MaterialLibrary, chunked, clear_scene, export_glb, load_image, lin, make_surface_textures,
                      normals_from_height, parse_args, render_still, sphere_dirs, sun_rig, world_stars, write_png, count_tris)


def grid_sphere(name, nlon, nlat, radius_at, mat):
    """A UV sphere whose vertices carry the equirectangular UVs the textures were made for. radius_at(lat, lon) gives the
    radius so the mesh can be displaced. The seam is duplicated (as glTF needs), so normals are set radially afterwards."""
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.verify()
    rows = []
    for j in range(nlat + 1):
        lat = math.pi / 2 - math.pi * j / nlat
        row = []
        for i in range(nlon + 1):
            lon = -math.pi + 2 * math.pi * i / nlon
            r = radius_at(lat, lon)
            v = bm.verts.new((r * math.cos(lat) * math.cos(lon), r * math.cos(lat) * math.sin(lon), r * math.sin(lat)))
            row.append(v)
        rows.append(row)
    grid = {}
    for j, row in enumerate(rows):
        for i, v in enumerate(row):
            grid[v] = (i, j)
    for j in range(nlat):
        for i in range(nlon):
            a, b, c, d = rows[j][i], rows[j][i + 1], rows[j + 1][i + 1], rows[j + 1][i]
            vs = [a, d, c, b]  # counter-clockwise seen from outside
            if j == 0:
                vs = [a, d, c]
            elif j == nlat - 1:
                vs = [a, d, b]
            try:
                f = bm.faces.new(vs)
            except ValueError:
                continue
            for loop in f.loops:
                gi, gj = grid[loop.vert]
                loop[uv_layer].uv = (gi / nlon, 1.0 - gj / nlat)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.uv_layers[0].name = "UVMap"
    mesh.materials.append(mat)
    for p in mesh.polygons:
        p.use_smooth = True
    try:
        mesh.normals_split_custom_set_from_vertices([v.co.normalized() for v in mesh.vertices])
    except Exception as e:  # pragma: no cover - older API
        print("custom normals not set:", e)
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return obj


def planet_material(name, textures, emission=True, rough_floor=None):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    uv = nt.nodes.new("ShaderNodeUVMap")
    alb = nt.nodes.new("ShaderNodeTexImage"); alb.image = load_image(textures["albedo"], "albedo", "sRGB")
    nor = nt.nodes.new("ShaderNodeTexImage"); nor.image = load_image(textures["normal"], "normal", "Non-Color")
    orm = nt.nodes.new("ShaderNodeTexImage"); orm.image = load_image(textures["orm"], "orm", "Non-Color")
    for t in (alb, nor, orm):
        nt.links.new(uv.outputs["UV"], t.inputs["Vector"])
        t.extension = "REPEAT"
    nt.links.new(alb.outputs["Color"], bsdf.inputs["Base Color"])
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nt.links.new(nor.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    nt.links.new(orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
    if emission and "lights" in textures:
        em = nt.nodes.new("ShaderNodeTexImage"); em.image = load_image(textures["lights"], "lights", "sRGB")
        nt.links.new(uv.outputs["UV"], em.inputs["Vector"])
        nt.links.new(em.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = 1.0
    return mat


def cloud_material(name, path):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    uv = nt.nodes.new("ShaderNodeUVMap")
    t = nt.nodes.new("ShaderNodeTexImage"); t.image = load_image(path, "clouds", "sRGB")
    nt.links.new(uv.outputs["UV"], t.inputs["Vector"])
    nt.links.new(t.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(t.outputs["Alpha"], bsdf.inputs["Alpha"])
    bsdf.inputs["Roughness"].default_value = 0.9
    bsdf.inputs["Specular IOR Level"].default_value = 0.0
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    if hasattr(mat, "blend_method"):
        mat.blend_method = "BLEND"
    return mat


def atmosphere_material(rim_hex, strength=2.2):
    mat = bpy.data.materials.new("atmosphere_shell")
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        if n.name != "Material Output":
            nt.nodes.remove(n)
    lw = nt.nodes.new("ShaderNodeLayerWeight"); lw.inputs["Blend"].default_value = 0.5
    ramp = nt.nodes.new("ShaderNodeMath"); ramp.operation = "POWER"; ramp.inputs[1].default_value = 7.0
    nt.links.new(lw.outputs["Facing"], ramp.inputs[0])
    em = nt.nodes.new("ShaderNodeEmission"); em.inputs["Color"].default_value = lin(rim_hex); em.inputs["Strength"].default_value = strength
    tr = nt.nodes.new("ShaderNodeBsdfTransparent")
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(ramp.outputs["Value"], mix.inputs["Fac"])
    nt.links.new(tr.outputs["BSDF"], mix.inputs[1])
    nt.links.new(em.outputs["Emission"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], nt.nodes["Material Output"].inputs["Surface"])
    if hasattr(mat, "surface_render_method"):
        mat.surface_render_method = "BLENDED"
    return mat


def build_textures(spec, out_dir, tex):
    """Computes every map for a world. `spec` supplies height(x,y,z,lat,lon) -> [0,1], albedo(h, ctx) -> rgb,
    rough(h, ctx) -> array, lights(h, ctx) -> rgb and clouds(x,y,z,lat,lon) -> alpha."""
    W, H = tex, tex // 2
    t0 = time.time()
    h = chunked(W, H, spec["height"]).astype(np.float32)
    _, _, _, lat, lon = sphere_dirs(W, H)
    print(f"  height {W}x{H} in {time.time() - t0:.1f}s")
    ctx = {"lat": lat, "lon": lon, "W": W, "H": H}

    def pass2(fn):
        x, y, z, la, lo = sphere_dirs(W, H)
        parts = []
        for r in range(0, H, 128):
            sl = slice(r, min(H, r + 128))
            c = {"lat": la[sl], "lon": lo[sl], "x": x[sl], "y": y[sl], "z": z[sl], "h": h[sl], "dh_e": ctx_grad[0][sl], "dh_n": ctx_grad[1][sl]}
            parts.append(fn(c))
        return np.concatenate(parts, axis=0)

    ctx_grad = ((np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5, (np.vstack([h[:1], h[:-1]]) - np.vstack([h[1:], h[-1:]])) * 0.5)
    albedo = pass2(spec["albedo"]); print(f"  albedo {time.time() - t0:.1f}s")
    rough = pass2(spec["rough"])
    metal = pass2(spec["metal"]) if "metal" in spec else np.zeros_like(h)
    occl = np.clip(0.6 + 0.4 * h, 0, 1)
    nrm = normals_from_height(h, spec["normal_strength"], lat=lat)
    lights = pass2(spec["lights"]); print(f"  lights {time.time() - t0:.1f}s")
    clouds = pass2(spec["clouds"]); print(f"  clouds {time.time() - t0:.1f}s")
    paths = {
        "albedo": write_png(os.path.join(out_dir, f"{spec['id']}_albedo.png"), albedo),
        "normal": write_png(os.path.join(out_dir, f"{spec['id']}_normal.png"), nrm),
        "orm": write_png(os.path.join(out_dir, f"{spec['id']}_orm.png"), np.stack([occl, rough, metal], axis=-1)),
        "lights": write_png(os.path.join(out_dir, f"{spec['id']}_lights.png"), lights),
        "clouds": write_png(os.path.join(out_dir, f"{spec['id']}_clouds.png"), clouds),
    }
    return paths, h


def build_planet(spec, build_extras=None):
    opts = parse_args()
    tex_dir = os.path.join(opts["out"], "tex")
    os.makedirs(tex_dir, exist_ok=True)
    clear_scene()
    t0 = time.time()
    print(f"planet {spec['id']}: textures at {opts['tex']}")
    paths, h = build_textures(spec, tex_dir, opts["tex"])
    H, W = h.shape

    def sample(lat, lon):
        r = min(H - 1, max(0, int((math.pi / 2 - lat) / math.pi * H)))
        c = int(((lon + math.pi) / (2 * math.pi)) * W) % W
        return float(h[r, c])

    amp = spec.get("displace", 0.012)
    sea = spec.get("sea", 0.0)
    mat = planet_material(f"{spec['id']}_surface", paths)
    lod0 = grid_sphere("Planet_LOD0", 128, 64, lambda la, lo: 1.0 + amp * (max(sample(la, lo), sea) - 0.5), mat)
    lod1 = grid_sphere("Planet_LOD1", 48, 24, lambda la, lo: 1.0 + amp * (max(sample(la, lo), sea) - 0.5), mat)
    cmat = cloud_material(f"{spec['id']}_clouds", paths["clouds"])
    clouds = grid_sphere("Clouds", 64, 32, lambda la, lo: 1.0 + spec.get("cloud_height", 0.012), cmat)
    exported = [lod0, lod1, clouds]
    extras_tris = 0
    if build_extras:
        more, extras_tris = build_extras(opts)
        exported += more
    tri = {"LOD0": count_tris([lod0]), "LOD1": count_tris([lod1]), "Clouds": count_tris([clouds]), "Extras": extras_tris}
    # Beauty scene: atmosphere shell goes in after the export list is fixed, so it is never exported.
    glb = os.path.join(opts["out"], f"planet_{spec['id']}.glb")
    size = export_glb(glb, selection_objects=exported)
    print(f"  glb {size / 1024:.0f} KB triangles {tri}")
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(opts["out"], f"planet_{spec['id']}.blend"), compress=True)
    if opts["render"]:
        world_stars()
        sun_rig(key_energy=spec.get("sun", 2.6), key_from=spec.get("sun_from", (-0.95, -0.25, 0.2)), rim_energy=0.0, fill=0.0)
        shell = grid_sphere("Atmosphere", 160, 80, lambda la, lo: 1.045, atmosphere_material(spec["rim"], spec.get("rim_strength", 2.4)))
        render_still(os.path.join(opts["render"], f"planet_{spec['id']}"), (0, 0, 0), spec.get("cam_distance", 3.6), 14, 28, lens=50, size=opts["size"], samples=opts["samples"])
    print(f"  done in {time.time() - t0:.1f}s")
    return tri
