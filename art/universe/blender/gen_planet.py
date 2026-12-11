"""A miniature planet: smooth displaced sphere with a palette-ramp surface, signature landmarks, night lights and an optional ring.

Ran under Blender 5.3.1 (see docs/UNIVERSE-ASSETS.md). Each world returns separate objects so the app can swap levels of detail:
Surface_<name>_LOD0, Landmarks_<name> (body), Glow_<name> (emissive windows, seams and road lights) and Ring_<name>.
"""
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

from art_direction import LOD
from common import colour, fbm, material, new_object, paint_vertices, rng_for, style
from gen_rings import make_ring
from landmarks import BUILDERS, RECIPES, box

BAND_WORLDS = {"gemini", "meta", "cloud", "notifications", "media"}
SEA_LEVEL = -0.05
SHOWCASE = Vector((0.57, -0.82, 0.31)).normalized()  # roughly where the hero camera looks from


def paler(hex_value, amount=0.55):
    r, g, b = (hex_value >> 16) & 255, (hex_value >> 8) & 255, hex_value & 255
    return (int(r + (255 - r) * amount) << 16) | (int(g + (255 - g) * amount) << 8) | int(b + (255 - b) * amount)


def seed_for(name):
    return sum(ord(c) * (i + 3) for i, c in enumerate(name)) % 10007


def height_at(p, seed):
    """Terrain height in roughly [-1, 1] for a unit direction p; smooth, with broad continents and soft ridges."""
    h = fbm(p.x * 1.6, p.y * 1.6, p.z * 1.6, seed, 4)
    ridge = 1.0 - abs(fbm(p.x * 3.2, p.y * 3.2, p.z * 3.2, seed + 77, 3)) * 2.0
    return h * 1.6 + 0.25 * ridge * max(h, 0.0)


def surface_radius(p, radius, amplitude, seed, bands):
    h = height_at(p, seed)
    if bands:
        h *= 0.45
    # Seas are flat (a calm shelf), land rises smoothly above them.
    land = max(h - SEA_LEVEL, 0.0)
    return radius * (1.0 + amplitude * (0.2 * min(h, SEA_LEVEL) + land))


def merge_into(dst, src):
    mesh = bpy.data.meshes.new("tmp")
    src.to_mesh(mesh)
    dst.from_mesh(mesh)
    bpy.data.meshes.remove(mesh)


def fibonacci(n):
    golden = math.pi * (3.0 - math.sqrt(5.0))
    for i in range(n):
        y = 1.0 - 2.0 * (i + 0.5) / n
        r = math.sqrt(max(0.0, 1.0 - y * y))
        a = golden * i
        yield Vector((math.cos(a) * r, math.sin(a) * r, y))


def place_landmarks(name, radius, amplitude, seed, bands):
    s = style(name)
    recipe = RECIPES.get(name)
    body, glow = bmesh.new(), bmesh.new()
    if not recipe:
        return body, glow, []
    rng = rng_for(name, "landmarks")
    total = sum(n for _, n, _ in recipe)
    spots = list(fibonacci(total * 6))
    rng.shuffle(spots)
    # The signature landmarks (the first two recipe lines) take the best spots facing the usual camera.
    front = sorted(spots, key=lambda q: q.dot(SHOWCASE))[-total * 2:]
    spots = [q for q in spots if q not in front] + front
    placed = []
    for builder_name, count, frac in recipe:
        builder = BUILDERS[builder_name]
        done = 0
        while done < count and spots:
            p = spots.pop()
            # Keep to land, away from the poles and from other buildings.
            if abs(p.z) > 0.82 or (not bands and height_at(p, seed) < SEA_LEVEL + 0.04):
                continue
            if any((p - q).length < 0.34 for q in placed):
                continue
            placed.append(p)
            done += 1
            r = surface_radius(p, radius, amplitude, seed, bands)
            tb, tg = bmesh.new(), bmesh.new()
            builder(tb, tg, radius * frac * 1.1)
            placement = (Matrix.Translation(p * (r - radius * 0.004)) @ Vector((0, 0, 1)).rotation_difference(p).to_matrix().to_4x4()
                         @ Matrix.Rotation(rng.uniform(0, math.tau), 4, "Z"))
            for part in (tb, tg):
                bmesh.ops.transform(part, matrix=placement, verts=part.verts)
            merge_into(body, tb)
            merge_into(glow, tg)
            tb.free()
            tg.free()
    return body, glow, placed


def add_lights(glow, name, radius, amplitude, seed, bands, placed):
    """Toy-town scale cues: small lit houses clustered around each landmark and a few lit roads between them."""
    rng = rng_for(name, "lights")
    for centre in placed:
        for _ in range(5):
            jitter = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-1, 1))) * 0.11
            p = (centre + jitter).normalized()
            if not bands and height_at(p, seed) < SEA_LEVEL + 0.02:
                continue
            r = surface_radius(p, radius, amplitude, seed, bands)
            tmp = bmesh.new()
            box(tmp, radius * 0.018, radius * 0.018, radius * 0.014, 0, 0, 0)
            bmesh.ops.transform(tmp, matrix=Matrix.Translation(p * r) @ Vector((0, 0, 1)).rotation_difference(p).to_matrix().to_4x4(), verts=tmp.verts)
            merge_into(glow, tmp)
            tmp.free()
    # Roads of lights along great-circle arcs between neighbouring landmarks.
    for a, b in zip(placed, placed[1:]):
        for k in range(1, 9):
            p = (a.lerp(b, k / 9.0)).normalized()
            if not bands and height_at(p, seed) < SEA_LEVEL + 0.02:
                continue
            r = surface_radius(p, radius, amplitude, seed, bands)
            tmp = bmesh.new()
            box(tmp, radius * 0.008, radius * 0.008, radius * 0.006, 0, 0, 0)
            bmesh.ops.transform(tmp, matrix=Matrix.Translation(p * r), verts=tmp.verts)
            merge_into(glow, tmp)
            tmp.free()


def make_planet(name, radius=1.0, lod="LOD0", with_ring=True):
    s = style(name)
    spec = LOD[lod]
    seed = seed_for(name)
    bands = name in BAND_WORLDS
    amplitude = 0.03 + 0.07 * s["roughness"]
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=spec["ico_subdivisions"], radius=1.0)
    for v in bm.verts:
        p = v.co.normalized()
        v.co = p * surface_radius(p, radius, amplitude, seed, bands)
    for f in bm.faces:
        f.smooth = True
    obj = new_object(f"Surface_{name}_LOD0", bm)

    base, accent = colour(s["base"]), colour(s["accent"])
    deep = tuple(min(1.0, c * 0.5) for c in base[:3])
    deep = (deep[0] * 0.7, deep[1] * 0.85, min(1.0, deep[2] * 1.3 + 0.01))

    def mix(a, b, t):
        t = max(0.0, min(1.0, t))
        return tuple(a[i] * (1 - t) + b[i] * t for i in range(3))

    def surface_colour(co):
        p = co.normalized()
        h = height_at(p, seed)
        if bands:
            band = 0.5 + 0.5 * math.sin(p.z * 9.0 + fbm(p.x * 2, p.y * 2, p.z * 2, seed) * 5.0)
            c = mix(mix(deep, base[:3], 0.8), accent[:3], band * 0.75)
        elif h < SEA_LEVEL:
            c = mix(deep, base[:3], 0.45 + (h + 0.6) * 0.3)
        else:
            c = mix(base[:3], accent[:3], 0.2 + (h - SEA_LEVEL) * 1.3)
            c = mix(c, tuple(0.5 + x * 0.5 for x in accent[:3]), max(0.0, abs(p.z) - 0.86) * 5.0)  # pale polar caps
        return c + (1.0,)

    paint_vertices(obj, surface_colour)
    obj.data.materials.append(material(f"{name}_surface", s["base"], "surface", vertex_colour=True))
    objects = [obj]

    if lod == "LOD0":
        body, glow, placed = place_landmarks(name, radius, amplitude, seed, bands)
        add_lights(glow, name, radius, amplitude, seed, bands, placed)
        if len(body.verts):
            lm = new_object(f"Landmarks_{name}", body)
            lm.data.materials.append(material(f"{name}_buildings", paler(s["accent"]), "building"))
            for poly in lm.data.polygons:
                poly.use_smooth = False
            objects.append(lm)
        else:
            body.free()
        if len(glow.verts):
            gl = new_object(f"Glow_{name}", glow)
            gl.data.materials.append(material(f"{name}_glow", s["glow"], "emissive_window", emission_hex=s["glow"]))
            objects.append(gl)
        else:
            glow.free()
    if with_ring and s["ring"] is not None:
        objects.append(make_ring(name, radius))
    return objects
