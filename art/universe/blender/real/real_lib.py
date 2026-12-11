"""Shared library for the realistic Universe assets (W-REAL). Run inside Blender 5.3.1 (headless).

What is here:
  * argument parsing and small file helpers;
  * vectorised noise (numpy) used to compute equirectangular terrain, cloud and light maps;
  * a PNG writer that needs nothing but numpy, so colour management cannot shift the bytes;
  * tileable panel-line, plating and heat-tile textures (albedo wear, normal, occlusion-roughness-metal);
  * a PBR material library (painted and brushed metal, ceramic heat tiles, glass, emissives);
  * `Builder`: a bmesh collector that groups geometry per material and applies box-projected UVs;
  * the lighting and render setup used for the 1024 px beauty stills, and the glTF export wrapper.

Nothing here downloads anything. Every texture is computed from noise. "Baked" in these assets means the maps are computed
from the same displacement field that displaces the Blender mesh, then written to disk; no Cycles bake is run.
"""
import math
import os
import struct
import sys
import zlib

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(HERE))


# --------------------------------------------------------------------------------------------------------------- args
def parse_args(extra=None):
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    opts = {"out": "art/universe/export/real", "render": None, "size": 1024, "samples": 32, "tex": 2048}
    if extra:
        opts.update(extra)
    i = 0
    while i < len(argv):
        key = argv[i].lstrip("-")
        if key in opts:
            cur = opts[key]
            opts[key] = type(cur)(argv[i + 1]) if cur is not None and not isinstance(cur, str) else argv[i + 1]
            i += 2
        else:
            i += 1
    opts["out"] = os.path.abspath(opts["out"])
    os.makedirs(opts["out"], exist_ok=True)
    if opts["render"]:
        opts["render"] = os.path.abspath(opts["render"])
        os.makedirs(opts["render"], exist_ok=True)
    return opts


def srgb_to_linear(c):
    return c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4


def rgb(hex_value):
    """0xRRGGBB to an sRGB float triple."""
    return (((hex_value >> 16) & 255) / 255.0, ((hex_value >> 8) & 255) / 255.0, (hex_value & 255) / 255.0)


def lin(hex_value, alpha=1.0):
    r, g, b = rgb(hex_value)
    return (srgb_to_linear(r), srgb_to_linear(g), srgb_to_linear(b), alpha)


# -------------------------------------------------------------------------------------------------------------- noise
def _hash01(ix, iy, iz, seed):
    n = (ix.astype(np.int64) * 374761393 + iy.astype(np.int64) * 668265263 + iz.astype(np.int64) * 1274126177 + seed * 362437) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    n = n ^ (n >> 16)
    return (n & 0xFFFF).astype(np.float32) / 65535.0


def vnoise(x, y, z, seed):
    """Smooth value noise in [-1, 1] over arrays of coordinates."""
    ix, iy, iz = np.floor(x), np.floor(y), np.floor(z)
    fx, fy, fz = (x - ix).astype(np.float32), (y - iy).astype(np.float32), (z - iz).astype(np.float32)
    fx, fy, fz = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy), fz * fz * (3 - 2 * fz)
    out = 0.0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (fx if dx else 1 - fx) * (fy if dy else 1 - fy) * (fz if dz else 1 - fz)
                out = out + w * _hash01(ix + dx, iy + dy, iz + dz, seed)
    return out * 2.0 - 1.0


def fbm(x, y, z, seed, octaves=5, lacunarity=2.03, gain=0.5):
    total, amp, freq, norm = 0.0, 1.0, 1.0, 0.0
    for i in range(octaves):
        total = total + amp * vnoise(x * freq, y * freq, z * freq, seed + 31 * i)
        norm += amp
        amp *= gain
        freq *= lacunarity
    return total / norm


def ridged(x, y, z, seed, octaves=5):
    total, amp, freq, norm = 0.0, 1.0, 1.0, 0.0
    for i in range(octaves):
        n = 1.0 - np.abs(vnoise(x * freq, y * freq, z * freq, seed + 17 * i))
        total = total + amp * n * n
        norm += amp
        amp *= 0.5
        freq *= 2.1
    return total / norm


def sphere_dirs(width, height):
    """Unit vectors for every texel of an equirectangular map, plus latitude and longitude. Row 0 is the north pole."""
    lon = ((np.arange(width, dtype=np.float32) + 0.5) / width) * 2 * np.pi - np.pi
    lat = np.pi / 2 - ((np.arange(height, dtype=np.float32) + 0.5) / height) * np.pi
    LON, LAT = np.meshgrid(lon, lat)
    x, y, z = np.cos(LAT) * np.cos(LON), np.cos(LAT) * np.sin(LON), np.sin(LAT)
    return x, y, z, LAT, LON


def chunked(width, height, fn, chunk=128, channels=None):
    """Runs fn(x, y, z, lat, lon) over row chunks so memory stays modest; returns the stacked result."""
    x, y, z, lat, lon = sphere_dirs(width, height)
    parts = []
    for r in range(0, height, chunk):
        sl = slice(r, min(height, r + chunk))
        parts.append(fn(x[sl], y[sl], z[sl], lat[sl], lon[sl]))
    return np.concatenate(parts, axis=0)


def smoothstep(a, b, v):
    t = np.clip((v - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def ramp(v, stops):
    """Colour ramp: stops is [(position, (r, g, b))...] in ascending order. v is an array in [0, 1]."""
    pos = [s[0] for s in stops]
    out = np.zeros(v.shape + (3,), dtype=np.float32)
    for c in range(3):
        out[..., c] = np.interp(v, pos, [s[1][c] for s in stops])
    return out


def normals_from_height(h, strength, wrap_x=True, lat=None):
    """Tangent-space normal map (OpenGL, +Y is up the image) from a height field. On a sphere, east-west texels shrink with
    cos(latitude), so the east-west slope is divided by it to keep slopes true."""
    dh_e = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * 0.5 if wrap_x else np.gradient(h, axis=1)
    up = np.vstack([h[:1], h[:-1]])
    down = np.vstack([h[1:], h[-1:]])
    dh_n = (up - down) * 0.5
    if lat is not None:
        dh_e = dh_e / np.maximum(np.cos(lat), 0.08)
    nx, ny, nz = -dh_e * strength, -dh_n * strength, np.ones_like(h)
    inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx * inv * 0.5 + 0.5, ny * inv * 0.5 + 0.5, nz * inv * 0.5 + 0.5], axis=-1)


# ----------------------------------------------------------------------------------------------------- image writing
def write_png(path, arr):
    """Writes an 8-bit PNG from a float array in [0, 1] (H x W, H x W x 3 or H x W x 4). No colour management."""
    a = np.clip(np.nan_to_num(arr), 0.0, 1.0)
    a = (a * 255.0 + 0.5).astype(np.uint8)
    h, w = a.shape[:2]
    ch = 1 if a.ndim == 2 else a.shape[2]
    ctype = {1: 0, 3: 2, 4: 6}[ch]
    raw = b"".join(b"\x00" + a[y].tobytes() for y in range(h))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, ctype, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(png)
    return path


def load_image(path, name, colourspace="sRGB"):
    img = bpy.data.images.load(path, check_existing=False)
    img.name = name
    img.colorspace_settings.name = colourspace
    img.pack()
    return img


# ------------------------------------------------------------------------------------- tileable surface textures
def _tile_noise(size, cells, seed, octaves=3):
    """Tileable value noise: lattice coordinates wrap at `cells`."""
    u = np.arange(size, dtype=np.float32) / size
    X, Y = np.meshgrid(u, u)
    total, amp, norm = np.zeros((size, size), np.float32), 1.0, 0.0
    for o in range(octaves):
        c = cells * (2 ** o)
        gx, gy = X * c, Y * c
        ix, iy = np.floor(gx).astype(np.int64), np.floor(gy).astype(np.int64)
        fx, fy = gx - ix, gy - iy
        fx, fy = fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)

        def h(a, b):
            return _hash01((a % c), (b % c), np.zeros_like(a), seed + 7 * o)

        v = (h(ix, iy) * (1 - fx) + h(ix + 1, iy) * fx) * (1 - fy) + (h(ix, iy + 1) * (1 - fx) + h(ix + 1, iy + 1) * fx) * fy
        total += amp * (v * 2 - 1)
        norm += amp
        amp *= 0.5
    return total / norm


def panel_height(size, seed, columns=6, rows=5, groove=0.012, rivets=True):
    """A tileable plating height field: irregular rectangular panels, grooves between them, rivet dots on the edges and a
    little scratch noise. Returns (height, panel_id_random) where the second is a per-panel random value for wear variation."""
    rng = np.random.default_rng(seed)
    u = np.arange(size, dtype=np.float32) / size
    X, Y = np.meshgrid(u, u)
    col_edges = np.sort(np.concatenate([[0.0], rng.uniform(0.08, 0.92, columns - 1)]))
    # Each column strip gets its own row edges, so the pattern is irregular like riveted plate rather than a grid.
    height = np.zeros((size, size), np.float32)
    ids = np.zeros((size, size), np.float32)
    edges_x = np.append(col_edges, 1.0)
    for ci in range(columns):
        x0, x1 = edges_x[ci], edges_x[ci + 1]
        mask = (X >= x0) & (X < x1)
        row_edges = np.sort(np.concatenate([[0.0], rng.uniform(0.1, 0.9, rows - 1)]))
        row_edges = np.append(row_edges, 1.0)
        for ri in range(rows):
            y0, y1 = row_edges[ri], row_edges[ri + 1]
            pm = mask & (Y >= y0) & (Y < y1)
            ids[pm] = rng.random()
            dx = np.minimum(X - x0, x1 - X)
            dy = np.minimum(Y - y0, y1 - Y)
            d = np.minimum(dx, dy)
            height[pm] = (np.clip(d / groove, 0.0, 1.0) ** 0.6)[pm]
            # A weld bead along the seam: a thin raised ripple just outside the groove, uneven in height.
            bead = np.exp(-(((d - groove * 2.7) / (groove * 0.32)) ** 2)) * (0.10 + 0.07 * np.sin((X + Y) * size * 0.55))
            height[pm] += bead[pm].astype(np.float32)
            if rivets:
                # Rivets sit just inside the edge, spaced along it.
                for t in np.linspace(0.08, 0.92, 7):
                    for px, py in ((x0 + groove * 2.2 + (x1 - x0 - groove * 4.4) * t, y0 + groove * 2.2), (x0 + groove * 2.2 + (x1 - x0 - groove * 4.4) * t, y1 - groove * 2.2)):
                        r2 = (X - px) ** 2 + (Y - py) ** 2
                        height += np.where(r2 < (groove * 0.35) ** 2, 0.18, 0.0).astype(np.float32) * pm
    height = height * 0.7 + 0.04 * _tile_noise(size, 64, seed + 3, 2)
    return height, ids


def alloy_height(size, seed):
    """Brushed structural alloy: fine directional streaks, bolt heads on a grid and a few rippled weld beads."""
    rng = np.random.default_rng(seed)
    u = np.arange(size, dtype=np.float32) / size
    X, Y = np.meshgrid(u, u)
    rows = rng.random(size).astype(np.float32)
    rows = np.convolve(np.pad(rows, 3, mode="wrap"), np.array([1, 2, 3, 4, 3, 2, 1], np.float32) / 16.0, mode="valid")
    h = 0.5 + 0.22 * (rows[:, None] - 0.5) + 0.03 * _tile_noise(size, 48, seed + 4, 2)
    for gx in np.linspace(0.06, 0.94, 8):
        for gy in np.linspace(0.06, 0.94, 8):
            r2 = (X - gx) ** 2 + (Y - gy) ** 2
            h += np.where(r2 < 0.014 ** 2, 0.20, 0.0) - np.where((r2 > 0.014 ** 2) & (r2 < 0.019 ** 2), 0.08, 0.0)
    for y0 in rng.uniform(0.15, 0.85, 3):
        h += np.exp(-(((Y - y0) / 0.007) ** 2)) * (0.16 + 0.08 * np.sin(X * size * 0.9))
    return h.astype(np.float32), np.full((size, size), 0.5, np.float32)


def tile_height(size, seed, n=8, gap=0.06):
    """Square heat-shield tiles with soft rounded edges and slight per-tile tilt."""
    rng = np.random.default_rng(seed)
    u = np.arange(size, dtype=np.float32) / size
    X, Y = np.meshgrid(u, u)
    fx, fy = (X * n) % 1.0, (Y * n) % 1.0
    ix, iy = (X * n).astype(int), (Y * n).astype(int)
    d = np.minimum(np.minimum(fx, 1 - fx), np.minimum(fy, 1 - fy))
    h = np.clip(d / gap, 0.0, 1.0) ** 0.5
    per = rng.random((n, n)).astype(np.float32)
    h = h * (0.85 + 0.15 * per[iy, ix]) + 0.03 * _tile_noise(size, 48, seed + 5, 2)
    return h, per[iy, ix]


def make_surface_textures(out_dir, prefix, size=1024, seed=5):
    """Writes <prefix>_wear.png (grey albedo variation), <prefix>_normal.png and <prefix>_orm.png (R occlusion, G roughness,
    B metal) for a plated hull, and the same three for ceramic heat tiles (<prefix>_tiles_*). Returns a dict of paths."""
    paths = {}
    for kind, (hfun, strength) in {"plate": (lambda: panel_height(size, seed), 2.6), "tiles": (lambda: tile_height(size, seed + 11), 2.2), "alloy": (lambda: alloy_height(size, seed + 31), 2.4)}.items():
        h, ids = hfun()
        n = normals_from_height(h * 8.0, strength)
        scr = _tile_noise(size, 12, seed + 9, 3)
        dirt = _tile_noise(size, 5, seed + 21, 4)
        grime = np.clip(0.5 + 0.35 * dirt + 0.12 * scr, 0, 1)
        wear = np.clip(0.80 + 0.15 * (ids - 0.5) - 0.20 * (1 - h) - 0.12 * np.clip(dirt, 0, 1) + 0.04 * scr, 0.35, 1.0)
        occl = np.clip(0.55 + 0.45 * h, 0, 1)
        if kind == "plate":
            rough = np.clip(0.50 + 0.3 * grime + 0.2 * (1 - h) + 0.14 * scr + 0.10 * (ids - 0.5), 0.25, 0.95)  # per-panel and dirt variation
        elif kind == "alloy":
            rough = np.clip(0.30 + 0.25 * grime + 0.16 * (h - 0.5) + 0.1 * scr, 0.18, 0.8)
        else:
            rough = np.clip(0.72 + 0.2 * grime, 0.5, 1.0)
        metal = np.full_like(h, 0.0) + (0.65 if kind == "plate" else (0.9 if kind == "alloy" else 0.05)) * np.clip(1.15 - 0.55 * (1 - h) - 0.2 * dirt, 0, 1)
        paths[f"{kind}_wear"] = write_png(os.path.join(out_dir, f"{prefix}_{kind}_wear.png"), wear)
        paths[f"{kind}_normal"] = write_png(os.path.join(out_dir, f"{prefix}_{kind}_normal.png"), n)
        paths[f"{kind}_orm"] = write_png(os.path.join(out_dir, f"{prefix}_{kind}_orm.png"), np.stack([occl, rough, metal], axis=-1))
    return paths


def mix_in(node, name):
    """The colour (RGBA) input of a Mix node: in Blender 4 and later the node has float, vector and colour sockets with the
    same names, and `inputs["A"]` would pick the float one."""
    return [s for s in node.inputs if s.name == name and s.type == "RGBA"][0]


def mix_out(node):
    return [s for s in node.outputs if s.name == "Result" and s.type == "RGBA"][0]


# ----------------------------------------------------------------------------------------------------- materials
class MaterialLibrary:
    """PBR materials built on the Principled BSDF, with textures wired so the glTF exporter writes them as PBR maps."""

    def __init__(self, textures):
        self.textures = textures
        self._images = {}
        self._cache = {}

    def _img(self, key, colourspace):
        if (key, colourspace) not in self._images:
            self._images[(key, colourspace)] = load_image(self.textures[key], os.path.basename(self.textures[key]), colourspace)
        return self._images[(key, colourspace)]

    def _base(self, name):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        for n in list(nt.nodes):
            if n.name != "Material Output":
                nt.nodes.remove(n)
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], nt.nodes["Material Output"].inputs["Surface"])
        return mat, nt, bsdf

    def _textured(self, name, colour_hex, kind, tint_strength=1.0, metallic=None, roughness_scale=1.0, normal_strength=1.0, clearcoat=0.0):
        key = (name,)
        if key in self._cache:
            return self._cache[key]
        mat, nt, bsdf = self._base(name)
        uv = nt.nodes.new("ShaderNodeUVMap")
        uv.uv_map = "UVMap"
        wear = nt.nodes.new("ShaderNodeTexImage"); wear.image = self._img(f"{kind}_wear", "sRGB")
        norm = nt.nodes.new("ShaderNodeTexImage"); norm.image = self._img(f"{kind}_normal", "Non-Color")
        orm = nt.nodes.new("ShaderNodeTexImage"); orm.image = self._img(f"{kind}_orm", "Non-Color")
        for t in (wear, norm, orm):
            nt.links.new(uv.outputs["UV"], t.inputs["Vector"])
        mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "MULTIPLY"
        mix.inputs[0].default_value = 1.0
        mix_in(mix, "B").default_value = lin(colour_hex)
        nt.links.new(wear.outputs["Color"], mix_in(mix, "A"))
        nt.links.new(mix_out(mix), bsdf.inputs["Base Color"])
        nmap = nt.nodes.new("ShaderNodeNormalMap"); nmap.inputs["Strength"].default_value = normal_strength
        nt.links.new(norm.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
        sep = nt.nodes.new("ShaderNodeSeparateColor")
        nt.links.new(orm.outputs["Color"], sep.inputs["Color"])
        if roughness_scale != 1.0:
            rs = nt.nodes.new("ShaderNodeMath"); rs.operation = "MULTIPLY"; rs.use_clamp = True; rs.inputs[1].default_value = roughness_scale
            nt.links.new(sep.outputs["Green"], rs.inputs[0]); nt.links.new(rs.outputs["Value"], bsdf.inputs["Roughness"])
        else:
            nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
        nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])
        if metallic is not None:
            # A metalness override: a constant, so the map is only used for roughness.
            for l in list(bsdf.inputs["Metallic"].links):
                nt.links.remove(l)
            bsdf.inputs["Metallic"].default_value = metallic
        if clearcoat:
            bsdf.inputs["Coat Weight"].default_value = clearcoat
        self._cache[key] = mat
        return mat

    # Named materials. The names are part of the contract with the renderer (nav lights and engine glow are found by name).
    def painted_metal(self, name, colour_hex, **kw):
        return self._textured(name, colour_hex, "plate", metallic=kw.pop("metallic", 0.55), clearcoat=kw.pop("clearcoat", 0.25), **kw)

    def brushed_metal(self, name, colour_hex, **kw):
        return self._textured(name, colour_hex, "plate", metallic=kw.pop("metallic", 0.92), normal_strength=kw.pop("normal_strength", 0.55), **kw)

    def ceramic_tiles(self, name, colour_hex, **kw):
        return self._textured(name, colour_hex, "tiles", metallic=0.0, **kw)

    def solar_cells(self, name, colour_hex=0x14204a):
        return self._textured(name, colour_hex, "tiles", metallic=0.55, clearcoat=0.6, normal_strength=0.7)

    def glass(self, name, colour_hex=0x0b1a2e, alpha=0.55):
        key = (name,)
        if key in self._cache:
            return self._cache[key]
        mat, nt, bsdf = self._base(name)
        bsdf.inputs["Base Color"].default_value = lin(colour_hex)
        bsdf.inputs["Roughness"].default_value = 0.04
        bsdf.inputs["Metallic"].default_value = 0.0
        bsdf.inputs["Alpha"].default_value = alpha
        bsdf.inputs["Coat Weight"].default_value = 1.0
        if hasattr(mat, "surface_render_method"):
            mat.surface_render_method = "BLENDED"
        if hasattr(mat, "blend_method"):
            mat.blend_method = "BLEND"
        self._cache[key] = mat
        return mat

    def emissive(self, name, colour_hex, strength=4.0, base_hex=None):
        key = (name,)
        if key in self._cache:
            return self._cache[key]
        mat, nt, bsdf = self._base(name)
        bsdf.inputs["Base Color"].default_value = lin(base_hex if base_hex is not None else 0x101010)
        bsdf.inputs["Roughness"].default_value = 0.4
        bsdf.inputs["Emission Color"].default_value = lin(colour_hex)
        bsdf.inputs["Emission Strength"].default_value = strength
        self._cache[key] = mat
        return mat

    def alloy(self, name, colour_hex, **kw):
        return self._textured(name, colour_hex, "alloy", metallic=kw.pop("metallic", 0.92), normal_strength=kw.pop("normal_strength", 0.9), **kw)

    def dark_metal(self, name, colour_hex=0x16181c):
        return self._textured(name, colour_hex, "plate", metallic=0.8, normal_strength=0.8)


# ------------------------------------------------------------------------------------------------ mesh building
class Builder:
    """Collects geometry per material in bmeshes, then makes one object per material. All transforms go through `xf`, a
    4x4 matrix, so primitives can be placed, rotated and scaled."""

    def __init__(self, name, mats):
        self.name = name
        self.mats = mats  # name -> bpy material
        self.bms = {}

    def bm(self, mat):
        if mat not in self.bms:
            self.bms[mat] = bmesh.new()
        return self.bms[mat]

    # --- primitives -------------------------------------------------------------------------------------------
    def box(self, mat, centre, size, rot=(0, 0, 0), panel=0.0, bevel=0.0):
        bm = self.bm(mat)
        m = Matrix.Translation(Vector(centre)) @ Matrix.LocRotScale(None, Euler(rot).to_quaternion(), Vector(size))
        res = bmesh.ops.create_cube(bm, size=1.0, matrix=m)
        faces = {f for v in res["verts"] for f in v.link_faces}
        if bevel > 0:
            bmesh.ops.bevel(bm, geom=list({e for f in faces for e in f.edges}), offset=bevel, segments=1, affect="EDGES")
        if panel > 0:
            self.panelise(bm, [f for f in faces if f.is_valid], panel)
        return res

    def cyl(self, mat, p0, p1, r0, r1=None, seg=16, caps=True, panel=0.0):
        """A (tapered) cylinder between two points."""
        bm = self.bm(mat)
        a, b = Vector(p0), Vector(p1)
        d = b - a
        length = d.length
        r1 = r0 if r1 is None else r1
        rot = d.to_track_quat("Z", "Y")
        m = Matrix.Translation(a) @ rot.to_matrix().to_4x4()
        res = bmesh.ops.create_cone(bm, cap_ends=caps, cap_tris=False, segments=seg, radius1=r0, radius2=r1, depth=length, matrix=m @ Matrix.Translation((0, 0, length / 2)))
        if panel > 0:
            faces = list({f for v in res["verts"] for f in v.link_faces if len(f.verts) == 4})
            self.panelise(bm, faces, panel)
        return res

    def sphere(self, mat, centre, radius, seg=12, rings=8, squash=(1, 1, 1)):
        bm = self.bm(mat)
        m = Matrix.Translation(Vector(centre)) @ Matrix.Diagonal(Vector((*squash, 1.0)))
        return bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=rings, radius=radius, matrix=m)

    def torus(self, mat, centre, major, minor, major_seg=32, minor_seg=8, rot=(0, 0, 0)):
        bm = self.bm(mat)
        m = Matrix.Translation(Vector(centre)) @ Euler(rot).to_matrix().to_4x4()
        verts = []
        for i in range(major_seg):
            a = 2 * math.pi * i / major_seg
            ring = []
            for j in range(minor_seg):
                b = 2 * math.pi * j / minor_seg
                r = major + minor * math.cos(b)
                ring.append(bm.verts.new(m @ Vector((r * math.cos(a), r * math.sin(a), minor * math.sin(b)))))
            verts.append(ring)
        for i in range(major_seg):
            for j in range(minor_seg):
                try:
                    bm.faces.new([verts[i][j], verts[(i + 1) % major_seg][j], verts[(i + 1) % major_seg][(j + 1) % minor_seg], verts[i][(j + 1) % minor_seg]])
                except ValueError:
                    pass

    def lathe(self, mat, profile, seg=24, xf=None, closed=False):
        """Revolves [(radius, z), ...] about Z. Used for nozzles and domes."""
        bm = self.bm(mat)
        m = xf or Matrix.Identity(4)
        rings = []
        for r, z in profile:
            rings.append([bm.verts.new(m @ Vector((r * math.cos(2 * math.pi * k / seg), r * math.sin(2 * math.pi * k / seg), z))) for k in range(seg)])
        for i in range(len(rings) - 1):
            for k in range(seg):
                try:
                    bm.faces.new([rings[i][k], rings[i][(k + 1) % seg], rings[i + 1][(k + 1) % seg], rings[i + 1][k]])
                except ValueError:
                    pass
        if closed:
            for ring in (rings[0], rings[-1]):
                try:
                    bm.faces.new(ring)
                except ValueError:
                    pass

    def loft(self, mat, sections, panel=0.0, cap_start=True, cap_end=True):
        """sections: list of lists of (x, y, z) rings with equal vertex counts, front to back. Quads between rings."""
        bm = self.bm(mat)
        rings = [[bm.verts.new(Vector(p)) for p in s] for s in sections]
        faces = []
        n = len(rings[0])
        for i in range(len(rings) - 1):
            for k in range(n):
                try:
                    faces.append(bm.faces.new([rings[i][k], rings[i][(k + 1) % n], rings[i + 1][(k + 1) % n], rings[i + 1][k]]))
                except ValueError:
                    pass
        if cap_start:
            try:
                bm.faces.new(list(reversed(rings[0])))
            except ValueError:
                pass
        if cap_end:
            try:
                bm.faces.new(rings[-1])
            except ValueError:
                pass
        if panel > 0:
            self.panelise(bm, faces, panel)

    def panelise(self, bm, faces, thickness, depth=None):
        depth = -thickness * 0.45 if depth is None else depth
        faces = [f for f in faces if f.is_valid and len(f.verts) in (3, 4)]
        if faces:
            bmesh.ops.inset_individual(bm, faces=faces, thickness=thickness, depth=depth, use_even_offset=True)

    # --- output -----------------------------------------------------------------------------------------------
    def build(self, parent=None, uv_scale=0.35, collection=None, suffix=""):
        """Creates objects, one per material, with triplanar-style box UVs. Returns the list of objects and the triangle count."""
        objs, tris = [], 0
        coll = collection or bpy.context.collection
        for mat_name, bm in self.bms.items():
            if not bm.faces:
                bm.free()
                continue
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            uv_layer = bm.loops.layers.uv.verify()
            for f in bm.faces:
                n = f.normal
                ax = max(range(3), key=lambda i: abs(n[i]))
                for loop in f.loops:
                    p = loop.vert.co
                    u, v = [(p.y, p.z), (p.x, p.z), (p.x, p.y)][ax]
                    loop[uv_layer].uv = (u * uv_scale, v * uv_scale)
            mesh = bpy.data.meshes.new(f"{self.name}_{mat_name}{suffix}")
            bm.to_mesh(mesh)
            if mesh.uv_layers:
                mesh.uv_layers[0].name = "UVMap"
            tris += sum(len(f.verts) - 2 for f in bm.faces)
            bm.free()
            mesh.materials.append(self.mats[mat_name])
            for p in mesh.polygons:
                p.use_smooth = False
            obj = bpy.data.objects.new(f"{mat_name}{suffix}", mesh)
            coll.objects.link(obj)
            if parent is not None:
                obj.parent = parent
            objs.append(obj)
        self.bms = {}
        return objs, tris


def empty(name, parent=None, loc=(0, 0, 0), rot=(0, 0, 0)):
    e = bpy.data.objects.new(name, None)
    e.empty_display_type = "PLAIN_AXES"
    e.location = loc
    e.rotation_euler = rot
    bpy.context.collection.objects.link(e)
    if parent is not None:
        e.parent = parent
    return e


def count_tris(objs):
    total = 0
    for o in objs:
        if o.type == "MESH":
            o.data.calc_loop_triangles()
            total += len(o.data.loop_triangles)
    return total


def descendants(root):
    out = []
    for c in root.children:
        out.append(c)
        out.extend(descendants(c))
    return out


def clear_scene():
    for o in list(bpy.data.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    for block in (bpy.data.meshes, bpy.data.materials, bpy.data.images, bpy.data.lights, bpy.data.cameras, bpy.data.actions):
        for item in list(block):
            block.remove(item)


# --------------------------------------------------------------------------------------------- lighting and render
def world_stars(density=0.9975, strength=1.0, ambient=0.003):
    """A black world with a procedural star field and a very faint blue ambient. Used for the beauty stills."""
    world = bpy.data.worlds.new("space")
    world.use_nodes = True
    nt = world.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    tex = nt.nodes.new("ShaderNodeTexNoise"); tex.inputs["Scale"].default_value = 900.0; tex.inputs["Detail"].default_value = 0.0
    cr = nt.nodes.new("ShaderNodeValToRGB")
    cr.color_ramp.elements[0].position = density
    cr.color_ramp.elements[0].color = (0, 0, 0, 1)
    cr.color_ramp.elements[1].position = min(1.0, density + 0.0012)
    cr.color_ramp.elements[1].color = (1, 1, 1, 1)
    coord = nt.nodes.new("ShaderNodeTexCoord")
    nt.links.new(coord.outputs["Generated"], tex.inputs["Vector"])
    nt.links.new(tex.outputs["Fac"], cr.inputs["Fac"])
    mix = nt.nodes.new("ShaderNodeMix"); mix.data_type = "RGBA"; mix.blend_type = "ADD"; mix.inputs[0].default_value = 1.0
    mix_in(mix, "B").default_value = (0.4 * ambient, 0.55 * ambient, 1.0 * ambient, 1)
    nt.links.new(cr.outputs["Color"], mix_in(mix, "A"))
    nt.links.new(mix_out(mix), bg.inputs["Color"])
    bg.inputs["Strength"].default_value = strength
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    bpy.context.scene.world = world


def sun_rig(key_energy=4.0, key_hex=0xFFF0D8, key_from=(-0.62, -0.5, 0.45), rim_energy=1.4, rim_hex=0x7FB0FF, rim_from=(0.7, 0.5, -0.1), fill=0.25):
    """Sun lamps. `*_from` is the direction from the subject towards the light."""
    for name, energy, hexv, frm in (("key", key_energy, key_hex, key_from), ("rim", rim_energy, rim_hex, rim_from)):
        data = bpy.data.lights.new(name, "SUN")
        data.energy = energy
        data.color = lin(hexv)[:3]
        data.angle = math.radians(0.6)
        obj = bpy.data.objects.new(name, data)
        obj.rotation_euler = (-Vector(frm)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.collection.objects.link(obj)
    if fill > 0:
        data = bpy.data.lights.new("fill", "SUN")
        data.energy = fill
        data.color = (0.5, 0.6, 0.9)
        obj = bpy.data.objects.new("fill", data)
        obj.rotation_euler = (math.radians(120), 0, math.radians(-120))
        bpy.context.collection.objects.link(obj)


def render_still(path_base, centre, distance, elevation_deg, azimuth_deg, lens=50, size=1024, samples=32, bloom=True):
    """Renders `<path_base>.png` and `<path_base>.webp` (opaque, star field) from an orbit camera."""
    scene = bpy.context.scene
    cam_data = bpy.data.cameras.new("cam")
    cam_data.lens = lens
    cam_data.clip_end = 5000
    cam = bpy.data.objects.new("cam", cam_data)
    bpy.context.collection.objects.link(cam)
    el, az = math.radians(elevation_deg), math.radians(azimuth_deg)
    c = Vector(centre)
    cam.location = c + Vector((distance * math.cos(el) * math.sin(az), -distance * math.cos(el) * math.cos(az), distance * math.sin(el)))
    cam.rotation_euler = (c - cam.location).to_track_quat("-Z", "Y").to_euler()
    scene.camera = cam
    scene.render.engine = "BLENDER_EEVEE"
    scene.eevee.taa_render_samples = samples
    try:
        scene.eevee.use_raytracing = False
    except Exception:
        pass
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.film_transparent = False
    scene.view_settings.view_transform = "AgX" if "AgX" in [i.identifier for i in bpy.types.ColorManagedViewSettings.bl_rna.properties["view_transform"].enum_items] else "Standard"
    scene.view_settings.look = "None"
    for fmt, ext, mode in (("PNG", "png", "RGB"), ("WEBP", "webp", "RGB")):
        scene.render.image_settings.file_format = fmt
        scene.render.image_settings.color_mode = mode
        scene.render.filepath = f"{path_base}.{ext}"
        bpy.ops.render.render(write_still=True)


def export_glb(path, root_names=None, animations=False, selection_objects=None):
    """Exports the given objects (and their children) as GLB with materials and baked textures, Y up."""
    bpy.ops.object.select_all(action="DESELECT")
    objs = selection_objects or [o for o in bpy.data.objects if o.type in ("MESH", "EMPTY")]
    for o in objs:
        o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", use_selection=True, export_apply=True, export_yup=True,
        export_animations=animations, export_image_format="AUTO", export_texcoords=True, export_normals=True,
        export_draco_mesh_compression_enable=False,
    )
    return os.path.getsize(path)
